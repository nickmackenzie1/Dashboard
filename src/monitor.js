// Background loop: checks every app's link, keeps 30 days of uptime,
// sends ntfy alerts, and runs "update all".
import { cfg } from './config.js';
import { collect } from './apps.js';
import { projectAction, systemStats } from './arcane.js';
import { backups } from './extras.js';
import * as store from './store.js';
import { reach } from './http.js';
import * as models from './models.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const state = {
  last: null, // last collect() result
  probes: {}, // key -> { ok, code, ms, at, error }
  fails: {}, // key -> consecutive failed checks
  job: null, // update-all job
  sparks: {}, // key -> { t: [], cpu: [], mem: [] } recent samples for sparklines
};

const SPARK_POINTS = 40;

// Keep the last few CPU/memory readings per app (and per machine) for sparklines.
export function sample(key, cpu, mem) {
  const s = (state.sparks[key] ||= { t: [], cpu: [], mem: [] });
  const now = Date.now();
  if (s.t.length && now - s.t[s.t.length - 1] < 5000) return;
  s.t.push(now);
  s.cpu.push(cpu == null ? null : Math.round(cpu * 10) / 10);
  s.mem.push(mem == null ? null : Math.round(mem));
  if (s.t.length > SPARK_POINTS) {
    s.t.shift();
    s.cpu.shift();
    s.mem.shift();
  }
}

let history; // key -> { [hourStart]: [okChecks, totalChecks] }
let alerts; // remembers what we've already told you about

export async function init() {
  history = await store.load('history', {});
  alerts = await store.load('alerts', { down: {}, updates: {}, disk: {}, backups: {} });
  for (const k of ['down', 'updates', 'disk', 'backups']) alerts[k] ||= {};
  tick();
  setInterval(tick, cfg.pollSeconds * 1000);
}

// ---------- link checks ----------

async function probe(url) {
  const t = Date.now();
  try {
    const res = await reach(url, { timeout: cfg.probeTimeoutMs, body: false, redirects: 0 });
    // Anything but a server error counts as answering (login pages return 401/302).
    // `https` set means the port only answered over https, so links should use that.
    return { ok: res.status < 500, code: res.status, ms: Date.now() - t, at: new Date().toISOString(), https: res.upgraded ? `https:${url.slice(5)}` : null };
  } catch (e) {
    return { ok: false, code: null, ms: null, at: new Date().toISOString(), error: e.code || e.name || e.message };
  }
}

// An app is "healthy" for uptime purposes if its containers are up and its link answers.
export function healthy(app) {
  if (app.status === 'down') return false;
  const p = state.probes[app.key];
  return p ? p.ok : true;
}

function record(key, ok) {
  const hour = Math.floor(Date.now() / HOUR) * HOUR;
  const h = (history[key] ||= {});
  const b = (h[hour] ||= [0, 0]);
  if (ok) b[0]++;
  b[1]++;
}

function prune() {
  const cutoff = Date.now() - cfg.historyDays * DAY;
  for (const [key, hours] of Object.entries(history)) {
    for (const t of Object.keys(hours)) if (Number(t) < cutoff) delete hours[t];
    if (!Object.keys(hours).length) delete history[key];
  }
}

// Daily uptime % for the last N days, oldest first (null = no data).
export function uptimeDays(key, days = cfg.historyDays) {
  const h = history?.[key] || {};
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = today.getTime() - (days - 1) * DAY;
  const out = Array.from({ length: days }, () => [0, 0]);
  for (const [t, [ok, total]] of Object.entries(h)) {
    const i = Math.floor((Number(t) - start) / DAY);
    if (i >= 0 && i < days) {
      out[i][0] += ok;
      out[i][1] += total;
    }
  }
  return out.map(([ok, total]) => (total ? Math.round((ok / total) * 1000) / 10 : null));
}

export function uptimePercent(key) {
  const d = uptimeDays(key).filter((x) => x != null);
  return d.length ? Math.round((d.reduce((a, b) => a + b, 0) / d.length) * 10) / 10 : null;
}

// ---------- alerts ----------

export async function notify(title, message, { priority = 'default', tags = [], click } = {}) {
  if (!cfg.ntfyUrl) return false;
  try {
    const headers = { Title: title, Priority: priority, Tags: tags.join(',') };
    if (click) headers.Click = click;
    if (cfg.ntfyToken) headers.Authorization = `Bearer ${cfg.ntfyToken}`;
    const res = await fetch(cfg.ntfyUrl, { method: 'POST', body: message, headers, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`${res.status}`);
    return true;
  } catch (e) {
    console.error(`[panel] ntfy failed: ${e.message}`);
    return false;
  }
}

function checkAppAlerts(apps) {
  const seen = new Set();
  for (const a of apps) {
    seen.add(a.key);
    const ok = healthy(a);
    state.fails[a.key] = ok ? 0 : (state.fails[a.key] || 0) + 1;
    const where = a.envName ? ` on ${a.envName}` : '';

    if (!ok && state.fails[a.key] >= cfg.downAfter && !alerts.down[a.key]) {
      alerts.down[a.key] = new Date().toISOString();
      const p = state.probes[a.key];
      const why = a.status === 'down' ? 'Stopped' : p && !p.ok ? `Not answering (${p.code || p.error})` : 'Unhealthy';
      notify(`${a.title || a.name} is down`, `${why}${where}.`, { priority: 'high', tags: ['red_circle'], click: a.links?.[0]?.url });
    } else if (ok && alerts.down[a.key]) {
      const since = Date.parse(alerts.down[a.key]);
      delete alerts.down[a.key];
      const mins = Math.max(1, Math.round((Date.now() - since) / 60000));
      notify(`${a.title || a.name} is back`, `Up again${where} after about ${mins} min.`, { tags: ['green_circle'] });
    }

    if (cfg.alertUpdates) {
      if (a.update?.has && !alerts.updates[a.key]) {
        alerts.updates[a.key] = new Date().toISOString();
        notify(`Update for ${a.title || a.name}`, `New image${a.update.count > 1 ? 's' : ''} available${where}. Open Panel to update.`, { priority: 'low', tags: ['arrow_up'] });
      } else if (!a.update?.has && alerts.updates[a.key]) {
        delete alerts.updates[a.key];
      }
    }
  }
  // Forget apps that no longer exist.
  for (const k of Object.keys(alerts.down)) if (!seen.has(k)) delete alerts.down[k];
}

async function checkDisk(envs) {
  for (const e of envs) {
    try {
      const s = await systemStats(e.id);
      if (!s.diskTotal) continue;
      const pct = (s.diskUsed / s.diskTotal) * 100;
      if (pct >= cfg.diskAlertPercent && !alerts.disk[e.id]) {
        alerts.disk[e.id] = true;
        notify(`${e.name} disk is ${Math.round(pct)}% full`, `${fmtGB(s.diskTotal - s.diskUsed)} left.`, { priority: 'high', tags: ['floppy_disk'] });
      } else if (pct < cfg.diskAlertPercent - 3) {
        delete alerts.disk[e.id];
      }
    } catch {}
  }
}

async function checkBackups() {
  const b = await backups();
  if (!b || b.error) return;
  for (const t of b.tasks) {
    const bad = !t.healthy && !t.running;
    if (bad && !alerts.backups[t.id]) {
      alerts.backups[t.id] = true;
      const when = t.lastRun ? new Date(t.lastRun).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) : null;
      const failed = !/done|success/.test(t.result);
      const why = failed
        ? `Last run${when ? ` (${when})` : ''} ended with: ${t.result}`
        : `Hasn't run since ${when || 'ever'}`;
      notify(`Backup problem: ${t.name}`, `${why}.`, { priority: 'high', tags: ['warning'] });
    } else if (!bad && alerts.backups[t.id]) {
      delete alerts.backups[t.id];
      notify(`Backup OK: ${t.name}`, 'Hyper Backup finished successfully.', { tags: ['white_check_mark'] });
    }
  }
}

const fmtGB = (b) => `${(b / 1024 ** 3).toFixed(0)} GB`;

// ---------- main loop ----------

let running = false;
let firstRun = true;

async function tick() {
  if (running) return;
  running = true;
  try {
    models.trackUsage();
    const result = await collect();
    state.last = { ...result, at: new Date().toISOString() };
    for (const a of result.apps) sample(a.key, a.cpu, a.mem);

    await Promise.all(
      result.apps.map(async (a) => {
        const url = a.links?.[0]?.url;
        if (!url || a.status === 'down') {
          delete state.probes[a.key];
          return;
        }
        state.probes[a.key] = await probe(url);
      }),
    );

    // Skip recording/alerting for environments that failed to answer at all.
    const okEnvs = new Set(result.envs.map((e) => e.id).filter((id) => !result.errors.some((x) => x.envId === id)));
    const apps = result.apps.filter((a) => okEnvs.has(a.envId));
    for (const a of apps) record(a.key, healthy(a));
    prune();
    store.save('history', history);

    // Don't fire alerts for whatever state things happened to be in when Panel started.
    if (firstRun) {
      for (const a of apps) {
        if (a.update?.has) alerts.updates[a.key] ||= new Date().toISOString();
      }
      firstRun = false;
    }
    checkAppAlerts(apps);
    await checkDisk(result.envs.filter((e) => okEnvs.has(e.id)));
    await checkBackups();
    store.save('alerts', alerts);
  } catch (e) {
    console.error(`[panel] poll failed: ${e.message}`);
  } finally {
    running = false;
  }
}

export function refreshSoon() {
  setTimeout(tick, 1500);
}

// ---------- update all ----------

export function startUpdateAll(apps) {
  if (state.job?.running) return state.job;
  const queue = apps.filter((a) => a.update?.has).map((a) => ({ key: a.key, name: a.title || a.name, envId: a.envId, id: a.id }));
  const job = { running: true, total: queue.length, done: [], failed: [], current: null, startedAt: new Date().toISOString() };
  state.job = job;
  (async () => {
    for (const q of queue) {
      job.current = q.name;
      try {
        await projectAction(q.envId, q.id, 'update');
        job.done.push(q.name);
      } catch (e) {
        job.failed.push({ name: q.name, error: e.message });
      }
    }
    job.current = null;
    job.running = false;
    job.finishedAt = new Date().toISOString();
    if (queue.length) {
      const msg = `${job.done.length} updated${job.failed.length ? `, ${job.failed.length} failed (${job.failed.map((f) => f.name).join(', ')})` : ''}.`;
      notify('Update all finished', msg, { tags: [job.failed.length ? 'warning' : 'white_check_mark'] });
    }
    refreshSoon();
  })();
  return job;
}
