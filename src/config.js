const env = process.env;
const num = (v, d) => (v == null || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

// ARCANE_ENVS="0:Box:192.168.4.25,3:NAS:192.168.4.21"  (id:name:linkHost) — optional.
// Without it, Panel shows every environment Arcane knows about.
const envs = list(env.ARCANE_ENVS).map((s) => {
  const [id, name, host] = s.split(':').map((x) => x?.trim());
  return { id, name: name || null, linkHost: host || null };
});

export const cfg = {
  port: num(env.PORT, 8080),
  dataDir: env.DATA_DIR || '/data',
  title: env.PANEL_TITLE || 'Panel',

  arcaneUrl: (env.ARCANE_URL || 'http://host.containers.internal:3552').replace(/\/+$/, ''),
  apiKey: env.ARCANE_API_KEY || '',
  envs,
  linkHost: env.LINK_HOST || '',

  password: env.PANEL_PASSWORD || '',
  familyPassword: env.FAMILY_PASSWORD || '',
  actions: (env.PANEL_ACTIONS ?? 'true') !== 'false',
  hide: new Set(list(env.PANEL_HIDE).map((s) => s.toLowerCase())),

  pollSeconds: Math.max(15, num(env.POLL_SECONDS, 60)),
  probeTimeoutMs: num(env.PROBE_TIMEOUT_MS, 5000),
  historyDays: num(env.HISTORY_DAYS, 30),

  ntfyUrl: (env.NTFY_URL || '').replace(/\/+$/, ''),
  ntfyToken: env.NTFY_TOKEN || '',
  downAfter: Math.max(1, num(env.ALERT_DOWN_AFTER, 2)),
  diskAlertPercent: num(env.DISK_ALERT_PERCENT, 90),
  alertUpdates: (env.ALERT_UPDATES ?? 'true') !== 'false',

  ollamaUrl: (env.OLLAMA_URL || '').replace(/\/+$/, ''),
  ollamaModel: env.OLLAMA_MODEL || '',

  wgUrl: (env.WG_URL || '').replace(/\/+$/, ''),
  wgUser: env.WG_USER || 'admin',
  wgPassword: env.WG_PASSWORD || '',

  dsmUrl: (env.DSM_URL || '').replace(/\/+$/, ''),
  dsmUser: env.DSM_USER || '',
  dsmPassword: env.DSM_PASSWORD || '',
  backupMaxAgeHours: num(env.BACKUP_MAX_AGE_HOURS, 36),
};
