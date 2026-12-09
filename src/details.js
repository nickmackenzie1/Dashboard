// "Fill in details": finds an icon, a one-line description, a group and the right
// link for each app. Icons come from the selfh.st catalog (matched on image names),
// the app's own web page gives a title and favicon, and Ollama fills the gaps.
import { cfg } from './config.js';
import * as store from './store.js';
import { reach } from './http.js';

const CATALOG_URL = process.env.ICON_CATALOG_URL || 'https://cdn.jsdelivr.net/gh/selfhst/icons@main/index.json';
const iconUrl = (slug) => `https://cdn.jsdelivr.net/gh/selfhst/icons@main/svg/${slug}.svg`;
const WEEK = 7 * 24 * 3_600_000;

const BASE_GROUPS = ['Media', 'AI', 'House', 'Infra', 'Tools', 'Network', 'Security'];

// ---------- icon catalog ----------

let catalog = null; // { slugs: Set, names: Map<normalized name, slug> }

async function loadCatalog() {
  if (catalog) return catalog;
  let cached = await store.load('icon-catalog', null);
  if (!cached || Date.now() - (cached.at || 0) > WEEK) {
    try {
      const res = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(String(res.status));
      const list = await res.json();
      cached = {
        at: Date.now(),
        icons: list.filter((x) => x.SVG === 'Yes').map((x) => [x.Reference, x.Name]),
      };
      store.save('icon-catalog', cached, 0);
    } catch (e) {
      console.error(`[panel] icon catalog download failed: ${e.message}`);
      if (!cached) cached = { at: 0, icons: [] };
    }
  }
  const slugs = new Set(cached.icons.map(([r]) => r));
  const names = new Map(cached.icons.map(([r, n]) => [norm(n), r]));
  const titles = new Map(cached.icons.map(([r, n]) => [r, n]));
  catalog = { slugs, names, titles };
  return catalog;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

const SUFFIXES = /[-_](server|app|web|ui|frontend|backend|api|core|docker|service|main|ce|oss)$/;

// Candidate names from the project name, compose service names and image names.
function tokens(app) {
  const out = [];
  const add = (t) => {
    if (!t) return;
    t = t.toLowerCase().replace(/^(docker|linuxserver|lscr\.io|ghcr\.io|library)[-_/]?/, '');
    for (let x = t, i = 0; i < 3 && x; i++) {
      if (!out.includes(x)) out.push(x);
      const y = x.replace(SUFFIXES, '');
      if (y === x) break;
      x = y;
    }
  };
  add(app.name);
  for (const img of app.images || []) {
    const path = img.split('@')[0].replace(/:[^/]+$/, '');
    const parts = path.split('/');
    add(parts[parts.length - 1]);
    if (parts.length > 1) add(parts[parts.length - 2].replace(/-app$|-labs?$|-org$|-hq$|-dev$/, ''));
  }
  for (const s of app.services || []) add(s);
  return out;
}

const ALIASES = { 'wg-easy': 'wireguard', wgeasy: 'wireguard', ollama: 'ollama', 'open-webui': 'open-webui', paperless: 'paperless-ngx', 'paperless-ngx': 'paperless-ngx', postgres: 'postgresql', redis: 'redis' };

function exactIcon(app, cat) {
  for (const t of tokens(app)) {
    if (ALIASES[t] && cat.slugs.has(ALIASES[t])) return ALIASES[t];
    if (cat.slugs.has(t)) return t;
    const byName = cat.names.get(norm(t));
    if (byName) return byName;
  }
  return null;
}

// A shortlist of plausible icons for Ollama to choose from.
function shortlist(app, cat, n = 10) {
  const ts = tokens(app).map(norm).filter((t) => t.length >= 3);
  const scored = [];
  for (const slug of cat.slugs) {
    if (/-(light|dark)$/.test(slug)) continue;
    const s = norm(slug);
    let best = 0;
    for (const t of ts) {
      if (s === t) best = Math.max(best, 100);
      else if (s.startsWith(t) || t.startsWith(s)) best = Math.max(best, 60 - Math.abs(s.length - t.length));
      else if (s.length >= 4 && (s.includes(t) || t.includes(s))) best = Math.max(best, 30 - Math.abs(s.length - t.length));
    }
    if (best > 0) scored.push([best, slug]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, n).map(([, s]) => s);
}

// ---------- the app's own web page ----------

async function pageInfo(url) {
  try {
    const res = await reach(url, { timeout: 5000 });
    const type = res.headers['content-type'] || '';
    const linkUrl = res.upgraded ? `https:${url.slice(5)}` : url;
    if (!type.includes('html')) return { ok: res.status < 500, linkUrl };
    const html = res.text;
    const pick = (re) => (html.match(re)?.[1] || '').replace(/\s+/g, ' ').trim();
    const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    const title = decode(pick(/<title[^>]*>([^<]{1,200})<\/title>/i));
    const desc = decode(
      pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,300})["']/i) ||
        pick(/<meta[^>]+content=["']([^"']{1,300})["'][^>]+name=["']description["']/i),
    );
    let favicon = null;
    const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
    const iconLink =
      links.find((l) => /rel=["'][^"']*apple-touch-icon/i.test(l)) ||
      links.find((l) => /rel=["'][^"']*icon[^"']*["']/i.test(l) && /\.svg|sizes=["'](1\d\d|[2-9]\d\d)/i.test(l)) ||
      links.find((l) => /rel=["'][^"']*icon/i.test(l));
    const href = iconLink?.match(/href=["']([^"']+)["']/i)?.[1];
    if (href && !href.startsWith('data:')) favicon = new URL(href, res.url).toString();
    return { ok: res.status < 500, title, desc, favicon, finalUrl: res.url, linkUrl };
  } catch {
    return { ok: false };
  }
}

async function isImage(url) {
  try {
    const res = await reach(url, { timeout: 4000, body: false });
    return res.status >= 200 && res.status < 300 && /^image\//.test(res.headers['content-type'] || '');
  } catch {
    return false;
  }
}

// ---------- Ollama ----------

let modelCache = null;
async function pickModel() {
  if (cfg.ollamaModel) return cfg.ollamaModel;
  if (modelCache) return modelCache;
  const get = async (p) => (await fetch(`${cfg.ollamaUrl}${p}`, { signal: AbortSignal.timeout(5000) })).json();
  // Prefer a model that's already loaded so we don't push it out of GPU memory.
  const ps = await get('/api/ps').catch(() => ({}));
  const loaded = (ps.models || []).map((m) => m.name)[0];
  if (loaded) return (modelCache = loaded);
  const tags = await get('/api/tags').catch(() => ({}));
  const models = (tags.models || []).filter((m) => !/embed/i.test(m.name)).sort((a, b) => a.size - b.size);
  return (modelCache = models[0]?.name || null);
}

async function askOllama(app, info) {
  const model = await pickModel();
  if (!model) throw new Error('No Ollama model available');
  const groups = info.groups;
  const icons = info.icons;
  const ports = app.ports.length ? app.ports : [];
  const schema = {
    type: 'object',
    properties: {
      icon: { type: 'string', enum: [...icons, 'none'] },
      description: { type: 'string' },
      group: { type: 'string', enum: groups },
      web_port: ports.length ? { type: 'integer', enum: ports } : { type: 'null' },
      family: { type: 'boolean' },
    },
    required: ['icon', 'description', 'group', 'web_port', 'family'],
  };
  const facts = {
    project: app.name,
    images: app.images,
    services: app.services,
    published_ports: ports,
    page_title: info.page?.title || null,
    page_description: info.page?.desc || null,
    arcane_tags: app.tags,
  };
  const prompt = `You're labelling apps on a home server dashboard.

App facts:
${JSON.stringify(facts, null, 2)}

Reply with JSON:
- icon: the icon slug that is this app (from the list), or "none" if none match
- description: what the app is for, in 2 to 5 plain words, no app name, no trailing period (e.g. "Photo library", "Private search engine", "Music server")
- group: the best group
- web_port: the port of its web page (not a database, API-only or VPN port)
- family: true only if a non-technical family member would open it day to day (photos, music, movies, recipes), false for admin and infrastructure`;

  const res = await fetch(`${cfg.ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      format: schema,
      keep_alive: '10m',
      options: { temperature: 0.1, num_ctx: 4096 },
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 160)}`);
  const body = await res.json();
  const text = (body.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  return { ...JSON.parse(text), model };
}

// ---------- the job ----------

export const job = { running: false, total: 0, done: 0, current: null, results: [], error: null, startedAt: null };

const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/[.。]+$/, '').trim().slice(0, 60);
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

async function suggestOne(app, cat, existingGroups) {
  const current = { title: app.title, icon: app.icon, description: app.description, group: app.group, link: app.links?.[0]?.url || null, family: app.family };
  const s = { title: null, icon: null, iconSlug: null, description: null, group: null, link: null, family: null };
  const sources = new Set();

  // 1. Catalog match on image/project names
  const exact = exactIcon(app, cat);
  if (exact) {
    s.iconSlug = exact;
    s.icon = iconUrl(exact);
    sources.add('icon catalog');
  }

  // 2. The app's own page: which port serves a web page, its title and favicon
  let page = null;
  const host = app.linkHost;
  const tryUrls = [current.link, ...(host ? app.ports.map((p) => `http://${host}:${p}`) : [])].filter(Boolean);
  const seen = new Set();
  for (const u of tryUrls) {
    if (seen.has(u)) continue;
    seen.add(u);
    const info = await pageInfo(u);
    if (info.ok && info.title) {
      page = { ...info, url: info.linkUrl || u };
      break;
    }
    if (!page && info.ok) page = { ...info, url: info.linkUrl || u };
  }
  if (page?.url && page.url !== current.link) s.link = page.url;
  if (!s.icon && page?.favicon && (await isImage(page.favicon))) {
    s.icon = page.favicon;
    sources.add('its web page');
  }

  const KNOWN_TITLES = { 'wg-easy': 'WireGuard', wgeasy: 'WireGuard', 'open-webui': 'Open WebUI', searxng: 'SearXNG', 'paperless-ngx': 'Paperless' };
  // A proper display name: the catalog's name for the icon, or a short page title.
  const pageTitle = (page?.title || '').split(/\s+[|\-–—:·]\s+/)[0].trim();
  const generic = /^(login|log in|sign in|home|dashboard|welcome|index)$/i;
  if (KNOWN_TITLES[app.name.toLowerCase()]) s.title = KNOWN_TITLES[app.name.toLowerCase()];
  else if (pageTitle && pageTitle.length <= 24 && !generic.test(pageTitle) && norm(pageTitle).includes(norm(app.name).slice(0, 4))) s.title = pageTitle;
  else if (s.iconSlug && cat.titles.get(s.iconSlug) && norm(cat.titles.get(s.iconSlug)).includes(norm(app.name).slice(0, 4))) s.title = cat.titles.get(s.iconSlug);

  // 3. Ollama for description, group, family, and a better icon/port if needed
  const groups = [...new Set([...existingGroups, ...BASE_GROUPS])];
  if (cfg.ollamaUrl) {
    try {
      const icons = exact ? [exact] : shortlist(app, cat);
      const r = await askOllama(app, { groups, icons, page });
      if (!s.iconSlug && r.icon && r.icon !== 'none' && cat.slugs.has(r.icon)) {
        s.iconSlug = r.icon;
        s.icon = iconUrl(r.icon);
      }
      if (r.description) s.description = cap(clean(r.description));
      if (r.group) s.group = r.group;
      if (typeof r.family === 'boolean') s.family = r.family;
      if (r.web_port && host && !s.link && !current.link?.includes(`:${r.web_port}`)) s.link = `http://${host}:${r.web_port}`;
      sources.add(`Ollama (${r.model})`);
    } catch (e) {
      s.error = e.message;
    }
  }
  if (!s.description && page) {
    const d = page.desc && page.desc.length <= 60 ? page.desc : '';
    if (d) {
      s.description = cap(clean(d));
      sources.add('its web page');
    }
  }

  // Only keep what's actually different.
  const changes = {};
  if (s.title && s.title !== current.title) changes.title = s.title;
  if (s.icon && s.icon !== current.icon) changes.icon = s.icon;
  if (s.description && s.description !== current.description) changes.description = s.description;
  if (s.group && s.group !== current.group) changes.group = s.group;
  if (s.link && s.link !== current.link) changes.link = s.link;
  if (s.family != null && s.family !== current.family) changes.family = s.family;
  return { key: app.key, name: app.name, envName: app.envName, current, changes, sources: [...sources], error: s.error || null };
}

export function start(apps, existingGroups) {
  if (job.running) return job;
  Object.assign(job, { running: true, total: apps.length, done: 0, current: null, results: [], error: null, startedAt: new Date().toISOString(), finishedAt: null });
  (async () => {
    try {
      const cat = await loadCatalog();
      for (const a of apps) {
        job.current = a.name;
        try {
          job.results.push(await suggestOne(a, cat, existingGroups));
        } catch (e) {
          job.results.push({ key: a.key, name: a.name, current: {}, changes: {}, sources: [], error: e.message });
        }
        job.done++;
      }
    } catch (e) {
      job.error = e.message;
    }
    job.current = null;
    job.running = false;
    job.finishedAt = new Date().toISOString();
  })();
  return job;
}

export function clear() {
  if (job.running) return job;
  Object.assign(job, { total: 0, done: 0, results: [], error: null, startedAt: null, finishedAt: null });
  return job;
}
