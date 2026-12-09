// Optional cards: Ollama, WireGuard (wg-easy v15), Synology Hyper Backup.
import { cfg } from './config.js';

const cache = new Map();
async function cached(name, ttlMs, fn) {
  const c = cache.get(name);
  if (c && Date.now() - c.at < ttlMs) return c.value;
  let value;
  try {
    value = await fn();
  } catch (e) {
    value = { error: e.message };
  }
  cache.set(name, { at: Date.now(), value });
  return value;
}

async function getJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeout || 8000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 160)}`);
  return JSON.parse(text);
}

// ---------- Ollama ----------
export function ollama() {
  if (!cfg.ollamaUrl) return null;
  return cached('ollama', 10_000, async () => {
    const [ps, ver] = await Promise.all([
      getJson(`${cfg.ollamaUrl}/api/ps`),
      getJson(`${cfg.ollamaUrl}/api/version`).catch(() => ({})),
    ]);
    return {
      version: ver.version || null,
      models: (ps.models || []).map((m) => ({
        name: m.name || m.model,
        size: m.size ?? null,
        vram: m.size_vram ?? null,
        until: m.expires_at || null,
        ctx: m.context_length ?? null,
      })),
    };
  });
}

// ---------- WireGuard (wg-easy v15, Basic auth) ----------
export function vpn() {
  if (!cfg.wgUrl || !cfg.wgPassword) return null;
  return cached('vpn', 15_000, async () => {
    const auth = `Basic ${Buffer.from(`${cfg.wgUser}:${cfg.wgPassword}`).toString('base64')}`;
    let body;
    try {
      body = await getJson(`${cfg.wgUrl}/api/client`, { headers: { Authorization: auth, Accept: 'application/json' } });
    } catch (e) {
      if (/^(400|401|403)\b/.test(e.message)) throw new Error(`wg-easy didn't accept the login. Check WG_USER (now "${cfg.wgUser}") and WG_PASSWORD.`);
      throw e;
    }
    const clients = Array.isArray(body) ? body : body.clients || body.data || [];
    const now = Date.now();
    return {
      clients: clients.map((c) => {
        const hs = c.latestHandshakeAt ? Date.parse(c.latestHandshakeAt) : null;
        return {
          name: c.name,
          enabled: c.enabled !== false,
          // WireGuard re-handshakes every 2 minutes while a peer is active.
          connected: !!hs && now - hs < 3 * 60_000,
          lastSeen: c.latestHandshakeAt || null,
          rx: c.transferRx ?? null,
          tx: c.transferTx ?? null,
        };
      }),
    };
  });
}

// ---------- Synology Hyper Backup ----------
let dsmSid = null;

async function dsm(api, method, version, params = {}, retry = true) {
  if (!dsmSid) {
    const login = await getJson(
      `${cfg.dsmUrl}/webapi/entry.cgi?${new URLSearchParams({
        api: 'SYNO.API.Auth', version: '6', method: 'login',
        account: cfg.dsmUser, passwd: cfg.dsmPassword, session: 'Panel', format: 'sid',
      })}`,
    );
    if (!login.success) throw new Error(`Synology login failed (code ${login.error?.code}) — use an account without 2-step verification`);
    dsmSid = login.data.sid;
  }
  const body = await getJson(
    `${cfg.dsmUrl}/webapi/entry.cgi?${new URLSearchParams({ api, method, version: String(version), _sid: dsmSid, ...params })}`,
  );
  if (!body.success) {
    if (retry && [105, 106, 107, 119].includes(body.error?.code)) {
      dsmSid = null;
      return dsm(api, method, version, params, false);
    }
    throw new Error(`${api}.${method} failed (code ${body.error?.code})`);
  }
  return body.data;
}

const toIso = (t) => {
  if (t == null || t === '' || t === 0) return null;
  if (typeof t === 'number') return new Date(t < 1e12 ? t * 1000 : t).toISOString();
  const d = Date.parse(String(t).replace(/\//g, '-'));
  return Number.isNaN(d) ? null : new Date(d).toISOString();
};

export function backups() {
  if (!cfg.dsmUrl || !cfg.dsmUser) return null;
  return cached('backups', 5 * 60_000, async () => {
    const additional = JSON.stringify(['last_bkp_time', 'next_bkp_time', 'last_bkp_result', 'is_modified', 'last_bkp_progress']);
    const data = await dsm('SYNO.Backup.Task', 'list', 1, { additional });
    const tasks = await Promise.all(
      (data.task_list || []).map(async (t) => {
        let s = t;
        try {
          s = { ...t, ...(await dsm('SYNO.Backup.Task', 'status', 1, { task_id: String(t.task_id), additional })) };
        } catch {}
        const last = toIso(s.last_bkp_time ?? s.last_bkp_end_time);
        const result = String(s.last_bkp_result || '').toLowerCase();
        const running = /backup|running|preparing/i.test(String(s.status || s.state || '')) && !/none|idle/i.test(String(s.status || ''));
        const ageH = last ? (Date.now() - Date.parse(last)) / 3_600_000 : null;
        const ok = /done|success|partial_success|^$/.test(result) && result !== '';
        return {
          id: t.task_id,
          name: t.name,
          target: t.target_type || t.data_type || t.repo_type || null,
          lastRun: last,
          nextRun: toIso(s.next_bkp_time),
          result: result || 'unknown',
          running,
          healthy: running || (ok && ageH != null && ageH <= cfg.backupMaxAgeHours),
          stale: !running && ageH != null && ageH > cfg.backupMaxAgeHours,
        };
      }),
    );
    return { tasks };
  });
}
