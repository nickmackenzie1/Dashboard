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

// A small line chart. values: numbers or nulls, oldest first.
export function spark(values, { w = 120, h = 28, min = null, max = null, cls = '' } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', `spark ${cls}`);
  svg.setAttribute('aria-hidden', 'true');
  const v = (values || []).filter((x) => x != null);
  if (v.length < 2) {
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', 0); line.setAttribute('x2', w);
    line.setAttribute('y1', h - 1); line.setAttribute('y2', h - 1);
    line.setAttribute('class', 'spark-empty');
    svg.append(line);
    return svg;
  }
  const lo = min ?? Math.min(...v);
  let hi = max ?? Math.max(...v);
  if (hi - lo < 1e-9) hi = lo + 1;
  const pts = v.map((x, i) => [(i / (v.length - 1)) * w, h - 2 - ((x - lo) / (hi - lo)) * (h - 4)]);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const area = document.createElementNS(ns, 'path');
  area.setAttribute('d', `${d}L${w},${h}L0,${h}Z`);
  area.setAttribute('class', 'spark-area');
  const line = document.createElementNS(ns, 'path');
  line.setAttribute('d', d);
  line.setAttribute('class', 'spark-line');
  line.setAttribute('vector-effect', 'non-scaling-stroke');
  const [lx, ly] = pts[pts.length - 1];
  const dot = document.createElementNS(ns, 'circle');
  dot.setAttribute('cx', lx); dot.setAttribute('cy', ly); dot.setAttribute('r', 2);
  dot.setAttribute('class', 'spark-dot');
  svg.append(area, line, dot);
  return svg;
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
    h('span', { class: 'val num', text }),
    h('span', { class: 'bar' }, h('i', { class: pct > 85 ? 'hot' : '', style: `width:${pct}%` })),
  );
}

function sparkMeter(label, text, values, opts) {
  return h('div', { class: 'meter spark-meter' },
    h('span', { class: 'label', text: label }),
    h('span', { class: 'val num', text }),
    spark(values, opts),
  );
}

// Box health strip: one row per environment.
export function healthStrip(envs, { showName = envs.length > 1 } = {}) {
  return envs.map((e) => {
    const s = e.stats;
    const named = showName || !s;
    const row = h('div', { class: `health${e.stats ? '' : ' off'}${named ? '' : ' solo'}` });
    if (named) row.append(h('div', { class: 'env-name' }, h('b', { text: e.name }), s?.hostname && s.hostname.toLowerCase() !== e.name.toLowerCase() ? h('span', { text: s.hostname }) : null));
    if (!s) {
      row.append(h('div', { class: 'env-err', text: e.error ? 'No stats from Arcane' : 'Offline' }));
      return row;
    }
    const cells = h('div', { class: 'cells' },
      sparkMeter('CPU', fmtPct(s.cpu), e.spark?.cpu?.length > 1 ? e.spark.cpu : [s.cpu, s.cpu], { min: 0, max: Math.max(20, ...(e.spark?.cpu || [s.cpu]).filter((x) => x != null)) * 1.3 }),
      meter('Memory', s.memUsed, s.memTotal, `${fmtBytes(s.memUsed)} / ${fmtBytes(s.memTotal)}`),
      s.diskTotal ? meter('Disk', s.diskUsed, s.diskTotal, `${fmtBytes(s.diskUsed)} / ${fmtBytes(s.diskTotal)}`) : null,
      ...(s.gpus || []).map((g) => meter('GPU', g.used, g.total, g.total ? `${fmtBytes(g.used)} / ${fmtBytes(g.total)}` : g.name)),
    );
    row.append(cells);
    return row;
  });
}
