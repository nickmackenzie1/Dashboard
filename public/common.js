export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

export const fmtBytes = (b) => {
  if (b == null) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(b >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
};
export const fmtPct = (c) => (c == null ? '–' : `${c.toFixed(c >= 10 ? 0 : 1)}%`);

export function ago(iso) {
  if (!iso) return 'never';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 0) {
    const f = -s;
    if (f < 3600) return `in ${Math.round(f / 60)} min`;
    if (f < 86400) return `in ${Math.round(f / 3600)} h`;
    return `in ${Math.round(f / 86400)} d`;
  }
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function icon(app, size = 30) {
  const box = h('span', { class: 'icon' });
  const letter = () => { box.textContent = (app.name || '?')[0].toUpperCase(); };
  if (app.icon) {
    const img = h('img', { alt: '', src: app.icon, width: size, height: size, loading: 'lazy' });
    img.onerror = letter;
    box.append(img);
  } else letter();
  return box;
}

// 30 little bars, one per day.
export function uptimeBars(days) {
  const wrap = h('span', { class: 'days', 'aria-hidden': 'true' });
  for (const d of days || []) {
    const cls = d == null ? 'none' : d >= 99.5 ? 'good' : d >= 95 ? 'meh' : 'bad';
    wrap.append(h('i', { class: cls, title: d == null ? 'No data' : `${d}%` }));
  }
  return wrap;
}

export function meter(label, used, total, text) {
  const pct = total ? Math.min(100, (used / total) * 100) : used ?? 0;
  return h('div', { class: 'meter' },
    h('span', { class: 'label', text: label }),
    h('span', { class: 'val', text }),
    h('span', { class: 'bar' }, h('i', { class: pct > 85 ? 'hot' : '', style: `width:${pct}%` })),
  );
}

// Box health strip: one row per environment.
export function healthStrip(envs, { showName = envs.length > 1 } = {}) {
  return envs.map((e) => {
    const s = e.stats;
    const row = h('div', { class: `health${e.stats ? '' : ' off'}` });
    if (showName || !s) row.append(h('div', { class: 'env-name', text: e.name + (s?.hostname && s.hostname !== e.name ? ` · ${s.hostname}` : '') }));
    if (!s) {
      row.append(h('div', { class: 'env-err', text: e.error ? 'No stats from Arcane' : 'Offline' }));
      return row;
    }
    const cells = h('div', { class: 'cells' },
      meter('CPU', s.cpu, 100, fmtPct(s.cpu)),
      meter('Memory', s.memUsed, s.memTotal, `${fmtBytes(s.memUsed)} / ${fmtBytes(s.memTotal)}`),
      s.diskTotal ? meter('Disk', s.diskUsed, s.diskTotal, `${fmtBytes(s.diskUsed)} / ${fmtBytes(s.diskTotal)}`) : null,
      ...(s.gpus || []).map((g) => meter('GPU', g.used, g.total, g.total ? `${fmtBytes(g.used)} / ${fmtBytes(g.total)}` : g.name)),
    );
    row.append(cells);
    return row;
  });
}
