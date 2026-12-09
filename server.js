// Panel — the House's breaker panel.
// Reads every project from Arcane and serves a tile dashboard with status,
// CPU/memory, update badges and start/stop/restart/update switches.
// The Arcane API key never leaves this server.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');

const cfg = {
  port: Number(process.env.PORT || 8080),
  arcaneUrl: (process.env.ARCANE_URL || 'http://host.containers.internal:3552').replace(/\/+$/, ''),
  apiKey: process.env.ARCANE_API_KEY || '',
  envId: process.env.ARCANE_ENV_ID || '0',
  // Host used to build links from published ports when a project has no x-arcane urls.
  linkHost: process.env.LINK_HOST || '',
  password: process.env.PANEL_PASSWORD || '',
  actions: (process.env.PANEL_ACTIONS ?? 'true') !== 'false',
  hide: new Set((process.env.PANEL_HIDE || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)),
  title: process.env.PANEL_TITLE || 'Panel',
};

if (!cfg.apiKey) console.warn('[panel] ARCANE_API_KEY is not set — Arcane will refuse requests.');

// ---------- Arcane client ----------

// Newer Arcane (v3) uses /api/agents/{id}/…, older releases used /api/environments/{id}/….
let prefix = null;

async function arcane(path, { method = 'GET', timeout = 20000 } = {}) {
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

async function base() {
  if (prefix) return prefix;
  for (const p of [`/api/agents/${cfg.envId}`, `/api/environments/${cfg.envId}`]) {
    try {
      await arcane(`${p}/projects?limit=1`);
      prefix = p;
      console.log(`[panel] using Arcane API at ${cfg.arcaneUrl}${p}`);
      return p;
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw e;
    }
  }
  throw new Error(`Could not reach Arcane projects API at ${cfg.arcaneUrl}`);
}

const list = (body) => (Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : []);

// ---------- Building the app list ----------

function linkFor(project, containers) {
  const urls = (project.urls || []).map((u) => (typeof u === 'string' ? { url: u } : u)).filter((u) => u?.url);
  if (urls.length) return urls;
  if (!cfg.linkHost) return [];
  const seen = new Set();
  const out = [];
  for (const c of containers) {
    for (const p of c.ports || []) {
      const pub = p.publicPort ?? p.PublicPort;
      if (!pub || seen.has(pub) || (p.type || p.Type) === 'udp') continue;
      seen.add(pub);
      out.push({ url: `http://${cfg.linkHost}:${pub}`, label: `:${pub}` });
    }
  }
  return out.sort((a, b) => Number(a.label.slice(1)) - Number(b.label.slice(1))).slice(0, 1);
}

function statusOf(p) {
  const running = p.runningCount ?? 0;
  const total = p.serviceCount ?? 0;
  if (total > 0 && running >= total) return 'up';
  if (running > 0) return 'partial';
  return 'down';
}

async function getApps() {
  const b = await base();
  const [projectsBody, containersBody] = await Promise.all([
    arcane(`${b}/projects?limit=500&sort=name&order=asc`),
    // Sorting by CPU makes Arcane attach a live resource sample to each container.
    arcane(`${b}/containers?limit=500&sort=cpuUsage&order=desc`).catch(() =>
      arcane(`${b}/containers?limit=500`).catch(() => ({ data: [] })),
    ),
  ]);

  const containers = list(containersBody);
  const byProject = new Map();
  for (const c of containers) {
    const key = c.labels?.['com.docker.compose.project'] || c.labels?.['io.podman.compose.project'];
    if (!key) continue;
    if (!byProject.has(key)) byProject.set(key, []);
    byProject.get(key).push(c);
  }

  const apps = list(projectsBody)
    .filter((p) => !p.isArchived)
    .filter((p) => !cfg.hide.has(String(p.name).toLowerCase()))
    .map((p) => {
      const cs = byProject.get(p.composeName || p.name) || byProject.get(p.name) || [];
      let cpu = null;
      let mem = null;
      let memLimit = null;
      for (const c of cs) {
        const s = c.resourceSample;
        if (!s) continue;
        cpu = (cpu ?? 0) + (s.cpuPercent || 0);
        mem = (mem ?? 0) + (s.memoryUsageBytes || 0);
        memLimit = Math.max(memLimit ?? 0, s.memoryLimitBytes || 0);
      }
      const unhealthy = cs.some((c) => /unhealthy/i.test(c.status || ''));
      const u = p.updateInfo;
      return {
        id: p.id,
        name: p.name,
        status: unhealthy && statusOf(p) === 'up' ? 'partial' : statusOf(p),
        running: p.runningCount ?? 0,
        total: p.serviceCount ?? 0,
        icon: p.iconDarkUrl || p.iconLightUrl || null,
        iconLight: p.iconLightUrl || null,
        links: linkFor(p, cs),
        cpu,
        mem,
        memLimit,
        update: u ? { has: !!u.hasUpdate, count: u.imagesWithUpdates || 0, checkedAt: u.lastCheckedAt || null } : null,
        tags: (p.tags || []).map((t) => t.name),
      };
    });

  return { title: cfg.title, actions: cfg.actions, at: new Date().toISOString(), apps };
}

async function runAction(id, action) {
  const b = await base();
  const pid = encodeURIComponent(id);
  switch (action) {
    case 'start':
      return arcane(`${b}/projects/${pid}/deploy?action=up`, { method: 'POST', timeout: 600000 });
    case 'stop':
      return arcane(`${b}/projects/${pid}?action=down`, { method: 'POST', timeout: 300000 });
    case 'restart':
      return arcane(`${b}/projects/${pid}?action=restart`, { method: 'POST', timeout: 300000 });
    case 'update':
      // pull + down + up
      return arcane(`${b}/projects/${pid}/deploy?action=redeploy`, { method: 'POST', timeout: 900000 });
    case 'check':
      return arcane(`${b}/updater/projects/${pid}/check`, { method: 'POST', timeout: 120000 });
    default: {
      const e = new Error('Unknown action');
      e.status = 400;
      throw e;
    }
  }
}

// ---------- HTTP ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function authorized(req) {
  if (!cfg.password) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [, pass] = Buffer.from(h.slice(6), 'base64').toString().split(/:(.*)/s);
  return pass === cfg.password;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');

    if (url.pathname === '/healthz') return send(res, 200, { ok: true });

    if (!authorized(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Panel"' });
      return res.end('Password required');
    }

    if (url.pathname === '/api/apps' && req.method === 'GET') {
      return send(res, 200, await getApps());
    }

    const m = url.pathname.match(/^\/api\/apps\/([^/]+)\/(start|stop|restart|update|check)$/);
    if (m && req.method === 'POST') {
      if (!cfg.actions) return send(res, 403, { error: 'Actions are turned off (PANEL_ACTIONS=false)' });
      // Same-origin only, so another site can't flip switches through your browser.
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Cross-origin request refused' });
      await runAction(decodeURIComponent(m[1]), m[2]);
      return send(res, 200, { ok: true });
    }

    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });

    let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    if (path === '/' || !extname(path)) path = '/index.html';
    const file = join(PUBLIC, path);
    if (!file.startsWith(PUBLIC)) return send(res, 404, 'Not found', 'text/plain');
    const data = await readFile(file).catch(() => null);
    if (!data) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    console.error('[panel]', e.message);
    send(res, e.status && e.status < 500 ? e.status : 502, { error: e.message });
  }
});

server.listen(cfg.port, () => console.log(`[panel] listening on :${cfg.port}, Arcane at ${cfg.arcaneUrl}`));
