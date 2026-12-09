// Arcane API client. Works with Arcane v3 (/api/agents/…) and older (/api/environments/…).
import { cfg } from './config.js';

let root = null; // '/api/agents' or '/api/environments'

export async function call(path, { method = 'GET', timeout = 20000 } = {}) {
  const res = await fetch(`${cfg.arcaneUrl}${path}`, {
    method,
    headers: { 'X-Api-Key': cfg.apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Arcane ${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  try { return JSON.parse(text); } catch { return text; }
}

export const list = (body) => (Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : []);

export async function getRoot() {
  if (root) return root;
  const probeId = cfg.envs[0]?.id || '0';
  for (const r of ['/api/agents', '/api/environments']) {
    try {
      await call(`${r}/${probeId}/projects?limit=1`);
      root = r;
      console.log(`[panel] using Arcane API at ${cfg.arcaneUrl}${r}`);
      return r;
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw e;
    }
  }
  throw new Error(`Could not reach Arcane at ${cfg.arcaneUrl}`);
}

let envCache = { at: 0, envs: [] };

// Every environment to show: { id, name, linkHost, online }
export async function environments() {
  if (Date.now() - envCache.at < 5 * 60_000 && envCache.envs.length) return envCache.envs;
  const r = await getRoot();
  let known = [];
  try {
    known = list(await call(`${r}?limit=100`)).map((e) => ({
      id: String(e.id),
      name: e.name || (String(e.id) === '0' ? 'Local' : `Env ${e.id}`),
      online: e.status ? !/offline|error/i.test(e.status) : true,
      enabled: e.enabled !== false,
      apiUrl: e.apiUrl || '',
    }));
  } catch {
    known = [{ id: '0', name: 'Local', online: true, enabled: true }];
  }

  let envs;
  if (cfg.envs.length) {
    envs = cfg.envs.map((c) => {
      const k = known.find((e) => e.id === c.id) || { id: c.id, name: `Env ${c.id}`, online: true };
      return { ...k, name: c.name || k.name, linkHost: c.linkHost || (c.id === '0' ? cfg.linkHost : hostOf(k.apiUrl)) };
    });
  } else {
    envs = known
      .filter((e) => e.enabled)
      .map((e) => ({ ...e, linkHost: e.id === '0' ? cfg.linkHost : hostOf(e.apiUrl) }));
  }
  envCache = { at: Date.now(), envs };
  return envs;
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

// Open a websocket, collect messages until it closes, `max` messages arrive, or timeout.
export function ws(path, { timeout = 4000, max = Infinity } = {}) {
  const url = `${cfg.arcaneUrl.replace(/^http/, 'ws')}${path}`;
  return new Promise((resolve, reject) => {
    const out = [];
    let sock;
    let opened = false;
    const finish = (err) => {
      clearTimeout(timer);
      try { sock?.close(); } catch {}
      if (err && !out.length) reject(err);
      else resolve(out);
    };
    const timer = setTimeout(() => finish(opened ? null : new Error(`Arcane websocket timed out: ${path}`)), timeout);
    try {
      sock = new WebSocket(url, { headers: { 'X-Api-Key': cfg.apiKey } });
    } catch (e) {
      return finish(e);
    }
    sock.onopen = () => { opened = true; };
    sock.onmessage = async (ev) => {
      const data = typeof ev.data === 'string' ? ev.data : Buffer.from(await ev.data.arrayBuffer?.() ?? ev.data).toString();
      out.push(data);
      if (out.length >= max) finish();
    };
    sock.onerror = () => finish(new Error(`Arcane websocket failed: ${path}`));
    sock.onclose = () => finish();
  });
}

const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

const statsCache = new Map();

export async function systemStats(envId) {
  const c = statsCache.get(envId);
  if (c && Date.now() - c.at < 8000) return c.stats;
  const r = await getRoot();
  const msgs = await ws(`${r}/${envId}/ws/system/stats?interval=2`, { max: 1, timeout: 6000 });
  let s = parse(msgs[0]);
  if (s?.data && typeof s.data === 'object') s = s.data;
  if (!s) throw new Error('No stats from Arcane');
  const stats = {
    hostname: s.hostname || null,
    cpu: s.cpuUsage ?? null,
    cpuCount: s.cpuCount ?? null,
    memUsed: s.memoryUsage ?? null,
    memTotal: s.memoryTotal ?? null,
    diskUsed: s.diskUsage ?? null,
    diskTotal: s.diskTotal ?? null,
    gpus: (s.gpus || []).map((g) => ({ name: g.name, used: g.memoryUsed, total: g.memoryTotal })),
  };
  statsCache.set(envId, { at: Date.now(), stats });
  return stats;
}

export async function projectLogs(envId, projectId, tail = 200) {
  const r = await getRoot();
  const msgs = await ws(
    `${r}/${envId}/ws/projects/${encodeURIComponent(projectId)}/logs?tail=${tail}&follow=false&format=text`,
    { timeout: 5000 },
  );
  const lines = [];
  for (const m of msgs) {
    const j = parse(m);
    if (Array.isArray(j)) for (const x of j) lines.push(typeof x === 'string' ? x : fmtLog(x));
    else if (j && typeof j === 'object') lines.push(fmtLog(j));
    else lines.push(...String(m).split('\n'));
  }
  return lines.filter((l) => l !== '').slice(-tail * 4);
}

function fmtLog(x) {
  const who = x.service || x.containerName || '';
  return `${who ? `${who} | ` : ''}${x.message ?? x.line ?? JSON.stringify(x)}`;
}

export async function projectAction(envId, projectId, action) {
  const r = await getRoot();
  const b = `${r}/${envId}`;
  const pid = encodeURIComponent(projectId);
  switch (action) {
    case 'start': return call(`${b}/projects/${pid}/deploy?action=up`, { method: 'POST', timeout: 600000 });
    case 'stop': return call(`${b}/projects/${pid}?action=down`, { method: 'POST', timeout: 300000 });
    case 'restart': return call(`${b}/projects/${pid}?action=restart`, { method: 'POST', timeout: 300000 });
    case 'update': return call(`${b}/projects/${pid}/deploy?action=redeploy`, { method: 'POST', timeout: 900000 });
    case 'check': return call(`${b}/updater/projects/${pid}/check`, { method: 'POST', timeout: 120000 });
    default: {
      const e = new Error('Unknown action');
      e.status = 400;
      throw e;
    }
  }
}
