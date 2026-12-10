// Panel — the House's breaker panel.
// Every app in Arcane on one page, with status, uptime, logs and a switch for each.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfg } from './src/config.js';
import { collect } from './src/apps.js';
import { projectAction, projectLogs, systemStats } from './src/arcane.js';
import { backups, ollama, vpn } from './src/extras.js';
import * as monitor from './src/monitor.js';
import * as store from './src/store.js';
import * as settings from './src/settings.js';
import * as details from './src/details.js';
import * as models from './src/models.js';

const PUBLIC = join(fileURLToPath(new URL('.', import.meta.url)), 'public');

if (!cfg.apiKey) console.warn('[panel] ARCANE_API_KEY is not set — Arcane will refuse requests.');

await settings.init();
await models.init();
const S = () => settings.get();

// ---------- data ----------

async function fresh() {
  const last = monitor.state.last;
  if (last && Date.now() - Date.parse(last.at) < 8000) return last;
  const r = await collect();
  monitor.state.last = { ...r, at: new Date().toISOString() };
  for (const a of r.apps) monitor.sample(a.key, a.cpu, a.mem);
  return monitor.state.last;
}

const cap = (s) => (s.length <= 3 ? s.toUpperCase() : s.charAt(0).toUpperCase() + s.slice(1));

function decorate(apps) {
  const s = S();
  const orderIdx = new Map(s.order.map((k, i) => [k, i]));
  return apps
    .map((a) => ({
      ...a,
      links: fixLinks(a),
      group: s.groups[a.key] || (a.tags[0] ? cap(a.tags[0]) : 'Apps'),
      pinned: s.pinned.includes(a.key),
      family: !s.familyHidden.includes(a.key),
      probe: monitor.state.probes[a.key] || null,
      healthy: monitor.healthy(a),
      uptime: monitor.uptimePercent(a.key),
      days: monitor.uptimeDays(a.key),
      spark: monitor.state.sparks[a.key] ? { cpu: monitor.state.sparks[a.key].cpu, mem: monitor.state.sparks[a.key].mem } : null,
    }))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const ia = orderIdx.get(a.key) ?? 1e6;
      const ib = orderIdx.get(b.key) ?? 1e6;
      return ia - ib || a.title.localeCompare(b.title);
    });
}

// If the link's port only answers over https, link to https instead.
function fixLinks(a) {
  const p = monitor.state.probes[a.key];
  if (!p?.https || !a.links?.length) return a.links;
  return [{ ...a.links[0], url: p.https }, ...a.links.slice(1)];
}

function groupOrder(apps) {
  const s = S();
  const names = [...new Set(apps.map((a) => a.group))];
  const idx = new Map(s.groupOrder.map((g, i) => [g, i]));
  return names.sort((a, b) => (idx.get(a) ?? 1e6) - (idx.get(b) ?? 1e6) || a.localeCompare(b));
}

async function envStats(envs) {
  return Promise.all(
    envs.map(async (e) => {
      let stats = null;
      let error = null;
      try { stats = await systemStats(e.id); } catch (err) { error = err.message; }
      const k = `env:${e.id}`;
      if (stats) monitor.sample(k, stats.cpu, stats.memUsed);
      const sp = monitor.state.sparks[k];
      return { id: e.id, name: e.name, online: e.online, stats, error, spark: sp ? { cpu: sp.cpu, mem: sp.mem } : null };
    }),
  );
}

async function fullState() {
  const r = await fresh();
  const apps = decorate(r.apps);
  const [envs, oll, wg, bk] = await Promise.all([envStats(r.envs), ollama(), vpn(), backups()]);
  return {
    title: cfg.title,
    actions: cfg.actions,
    alerts: !!cfg.ntfyUrl,
    at: r.at,
    envs,
    groups: groupOrder(apps),
    apps,
    errors: r.errors,
    job: monitor.state.job,
    extras: { ollama: oll, vpn: wg, backups: bk },
    needsDetails: apps.filter((a) => needsDetails(a)).map((a) => a.key),
    details: details.job.startedAt ? details.job : null,
    ollama: !!cfg.ollamaUrl,
  };
}

const needsDetails = (a) => !S().detailsDone.includes(a.key) && (!a.icon || !a.description || !a.links?.length);

// Read-only, trimmed data for the family page and TV mode.
async function viewState(mode) {
  const r = await fresh();
  let apps = decorate(r.apps);
  if (mode === 'family') apps = apps.filter((a) => a.family && a.links?.length);
  const out = {
    title: cfg.title,
    at: r.at,
    groups: groupOrder(apps),
    apps: apps.map((a) => ({
      key: a.key,
      name: a.title,
      icon: a.icon,
      description: a.description,
      group: a.group,
      envName: r.envs.length > 1 ? a.envName : null,
      up: a.healthy,
      status: a.status,
      link: a.links?.[0]?.url || null,
      ...(mode === 'tv' ? { uptime: a.uptime, cpu: a.cpu, mem: a.mem, update: !!a.update?.has } : {}),
    })),
  };
  if (mode === 'tv') {
    const [envs, oll, wg, bk] = await Promise.all([envStats(r.envs), ollama(), vpn(), backups()]);
    out.envs = envs;
    out.extras = {
      ollama: oll && !oll.error ? { models: oll.models.map((m) => m.name) } : null,
      vpn: wg && !wg.error ? { connected: wg.clients.filter((c) => c.connected).map((c) => c.name) } : null,
      backups: bk && !bk.error ? { ok: bk.tasks.every((t) => t.healthy), tasks: bk.tasks.map((t) => ({ name: t.name, healthy: t.healthy, lastRun: t.lastRun })) } : null,
    };
  }
  return out;
}

async function findApp(key) {
  const r = await fresh();
  const a = r.apps.find((x) => x.key === key);
  if (!a) {
    const e = new Error('No such app');
    e.status = 404;
    throw e;
  }
  return a;
}

// ---------- HTTP ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function passwordFrom(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return null;
  return Buffer.from(h.slice(6), 'base64').toString().split(/:(.*)/s)[1] ?? null;
}

// admin: PANEL_PASSWORD. viewer (family page, TV): FAMILY_PASSWORD or the admin password.
function allowed(req, tier) {
  const pass = passwordFrom(req);
  if (tier === 'viewer') {
    if (!cfg.familyPassword) return true;
    return pass === cfg.familyPassword || (cfg.password && pass === cfg.password);
  }
  return !cfg.password || pass === cfg.password;
}

function challenge(res, tier) {
  res.writeHead(401, { 'WWW-Authenticate': `Basic realm="${tier === 'viewer' ? 'House' : 'Panel'}"` });
  res.end('Password required');
}

async function body(req) {
  let s = '';
  for await (const chunk of req) {
    s += chunk;
    if (s.length > 100_000) throw Object.assign(new Error('Too large'), { status: 413 });
  }
  try { return s ? JSON.parse(s) : {}; } catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

async function serveFile(res, path) {
  const file = join(PUBLIC, normalize(path).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC)) return send(res, 404, 'Not found', 'text/plain');
  const data = await readFile(file).catch(() => null);
  if (!data) return send(res, 404, 'Not found', 'text/plain');
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': file.endsWith('.woff2') ? 'public, max-age=31536000, immutable' : 'no-cache' });
  res.end(data);
}

const PAGES = { '/': ['admin', 'index.html'], '/models': ['admin', 'models.html'], '/family': ['viewer', 'family.html'], '/tv': ['viewer', 'tv.html'] };
const SHARED = new Set(['/fonts/jost-latin-400-normal.woff2', '/fonts/jost-latin-500-normal.woff2', '/fonts/jost-latin-600-normal.woff2', '/fonts/jetbrains-mono-latin-400-normal.woff2', '/fonts/jetbrains-mono-latin-600-normal.woff2', '/style.css', '/common.js', '/family.js', '/tv.js', '/icon.svg', '/manifest.webmanifest', '/family.webmanifest']);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname.replace(/\/+$/, '') || '/';

    if (p === '/healthz') return send(res, 200, { ok: true });

    // Pages
    if (PAGES[p] && req.method === 'GET') {
      const [tier, file] = PAGES[p];
      if (!allowed(req, tier)) return challenge(res, tier);
      return serveFile(res, file);
    }

    // Read-only data for family / TV
    if (p === '/api/view' && req.method === 'GET') {
      if (!allowed(req, 'viewer')) return challenge(res, 'viewer');
      return send(res, 200, await viewState(url.searchParams.get('mode') === 'tv' ? 'tv' : 'family'));
    }

    if (SHARED.has(p)) return serveFile(res, p);

    // Everything else is admin.
    if (!allowed(req, 'admin')) return challenge(res, 'admin');

    if (p === '/api/state' && req.method === 'GET') return send(res, 200, await fullState());

    if (req.method === 'POST' && !sameOrigin(req)) return send(res, 403, { error: 'Cross-origin request refused' });

    let m = p.match(/^\/api\/apps\/([^/]+)\/logs$/);
    if (m && req.method === 'GET') {
      const a = await findApp(decodeURIComponent(m[1]));
      const tail = Math.min(1000, Math.max(20, Number(url.searchParams.get('tail')) || 200));
      return send(res, 200, { name: a.name, lines: await projectLogs(a.envId, a.id, tail) });
    }

    m = p.match(/^\/api\/apps\/([^/]+)\/(start|stop|restart|update|check)$/);
    if (m && req.method === 'POST') {
      if (!cfg.actions) return send(res, 403, { error: 'Actions are turned off (PANEL_ACTIONS=false)' });
      const a = await findApp(decodeURIComponent(m[1]));
      await projectAction(a.envId, a.id, m[2]);
      monitor.state.last = null;
      monitor.refreshSoon();
      return send(res, 200, { ok: true });
    }

    if (p === '/api/update-all' && req.method === 'POST') {
      if (!cfg.actions) return send(res, 403, { error: 'Actions are turned off (PANEL_ACTIONS=false)' });
      const r = await fresh();
      return send(res, 200, monitor.startUpdateAll(r.apps));
    }

    if (p === '/api/settings' && req.method === 'POST') return send(res, 200, settings.update(await body(req)));

    if (p === '/api/details/suggest' && req.method === 'POST') {
      const b = await body(req);
      const apps = decorate((await fresh()).apps);
      const pick = Array.isArray(b.keys) ? apps.filter((a) => b.keys.includes(a.key)) : b.all ? apps : apps.filter(needsDetails);
      if (!pick.length) return send(res, 400, { error: 'Every app already has its details' });
      return send(res, 200, details.start(pick, groupOrder(apps)));
    }
    if (p === '/api/details/clear' && req.method === 'POST') return send(res, 200, details.clear());

    // Models page
    if (p === '/api/models' && req.method === 'GET') return send(res, 200, await models.state());
    if (p === '/api/models/check' && req.method === 'POST') return send(res, 200, models.maybeCheck(true));
    if (p === '/api/models/pull' && req.method === 'POST') {
      if (!cfg.actions) return send(res, 403, { error: 'Actions are turned off (PANEL_ACTIONS=false)' });
      const b = await body(req);
      return send(res, 200, models.pull(String(b.model || '')));
    }
    if (p === '/api/models/delete' && req.method === 'POST') {
      if (!cfg.actions) return send(res, 403, { error: 'Actions are turned off (PANEL_ACTIONS=false)' });
      const b = await body(req);
      await models.remove(String(b.model || ''));
      return send(res, 200, { ok: true });
    }
    if (p === '/api/models/dismiss' && req.method === 'POST') {
      const b = await body(req);
      models.dismiss(String(b.id || ''));
      return send(res, 200, { ok: true });
    }

    if (p === '/api/test-alert' && req.method === 'POST') {
      if (!cfg.ntfyUrl) return send(res, 400, { error: 'NTFY_URL is not set' });
      const ok = await monitor.notify('Panel test', 'Alerts from Panel are working.', { tags: ['bell'] });
      return send(res, ok ? 200 : 502, ok ? { ok } : { error: 'ntfy did not accept the message' });
    }

    if (req.method === 'GET' && extname(p)) return serveFile(res, p);
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error('[panel]', e.message);
    send(res, e.status && e.status < 500 ? e.status : 502, { error: e.message });
  }
});

await monitor.init();
server.listen(cfg.port, () => console.log(`[panel] listening on :${cfg.port}, Arcane at ${cfg.arcaneUrl}`));

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await store.flushAll();
    process.exit(0);
  });
}
