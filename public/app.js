const $ = (s, el = document) => el.querySelector(s);
const grid = $('#grid');
const tpl = $('#tile');
const msg = $('#msg');
const REFRESH_MS = 10000;

let state = { apps: [], actions: true };
let filter = 'all';
const busy = new Set();

const fmtBytes = (b) => {
  if (b == null) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(b >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
};
const fmtCpu = (c) => (c == null ? '–' : `${c.toFixed(c >= 10 ? 0 : 1)}%`);

function showMsg(text, err = false) {
  msg.hidden = !text;
  msg.textContent = text || '';
  msg.classList.toggle('err', err);
}

function matches(a) {
  if (filter === 'up') return a.status !== 'down';
  if (filter === 'down') return a.status === 'down';
  if (filter === 'update') return a.update?.has;
  return true;
}

function render() {
  const { apps } = state;
  const up = apps.filter((a) => a.status !== 'down').length;
  $('#t-up').textContent = up;
  $('#t-down').textContent = apps.length - up;
  const upd = apps.filter((a) => a.update?.has).length;
  $('#t-upd').textContent = upd;
  $('#t-upd').classList.toggle('has', upd > 0);
  const cpu = apps.reduce((s, a) => s + (a.cpu || 0), 0);
  const mem = apps.reduce((s, a) => s + (a.mem || 0), 0);
  const anyStats = apps.some((a) => a.cpu != null);
  $('#t-cpu').textContent = anyStats ? fmtCpu(cpu) : '–';
  $('#t-mem').textContent = anyStats ? fmtBytes(mem) : '–';

  const shown = apps.filter(matches);
  if (!apps.length) showMsg('No projects found in Arcane.');
  else if (!shown.length) showMsg('Nothing here.');
  else showMsg('');

  const existing = new Map([...grid.children].map((li) => [li.dataset.id, li]));
  const order = [];
  for (const a of shown) {
    const li = existing.get(a.id) || tpl.content.firstElementChild.cloneNode(true);
    existing.delete(a.id);
    fill(li, a);
    order.push(li);
  }
  for (const li of existing.values()) li.remove();
  order.forEach((li, i) => { if (grid.children[i] !== li) grid.insertBefore(li, grid.children[i] || null); });
}

function fill(li, a) {
  li.dataset.id = a.id;
  li.className = `tile ${a.status}${busy.has(a.id) ? ' busy' : ''}`;
  $('.name', li).textContent = a.name;
  $('.name', li).title = a.name;

  const icon = $('.icon', li);
  const src = a.icon || a.iconLight;
  if (src) {
    if (icon.dataset.src !== src) {
      icon.dataset.src = src;
      icon.innerHTML = '';
      const img = new Image();
      img.alt = '';
      img.src = src;
      img.onerror = () => { icon.textContent = a.name[0].toUpperCase(); };
      icon.append(img);
    }
  } else {
    icon.textContent = a.name[0].toUpperCase();
    delete icon.dataset.src;
  }

  const word = busy.has(a.id) ? 'Working…' : a.status === 'up' ? 'Running' : a.status === 'partial' ? 'Partly running' : 'Stopped';
  $('.state-text', li).textContent = a.total ? `${word} · ${a.running}/${a.total}` : word;

  $('.badge', li).hidden = !a.update?.has;
  $('.badge', li).title = a.update?.checkedAt ? `Checked ${new Date(a.update.checkedAt).toLocaleString()}` : '';

  $('.cpu', li).textContent = fmtCpu(a.cpu);
  $('.mem', li).textContent = fmtBytes(a.mem);
  const cpuBar = $('.cpu-bar', li);
  cpuBar.style.width = `${Math.min(100, a.cpu || 0)}%`;
  cpuBar.classList.toggle('hot', (a.cpu || 0) > 80);
  const memPct = a.memLimit ? (a.mem / a.memLimit) * 100 : 0;
  const memBar = $('.mem-bar', li);
  memBar.style.width = `${Math.min(100, memPct)}%`;
  memBar.classList.toggle('hot', memPct > 80);

  const open = $('.open', li);
  const link = a.links?.[0];
  if (link && a.status !== 'down') {
    open.href = link.url;
    open.removeAttribute('aria-disabled');
    open.title = link.url;
  } else {
    open.removeAttribute('href');
    open.setAttribute('aria-disabled', 'true');
    open.title = link ? 'Stopped' : 'No link — add x-arcane urls to the compose file';
  }

  const power = $('.power', li);
  power.dataset.a = a.status === 'down' ? 'start' : 'stop';
  power.textContent = a.status === 'down' ? 'Start' : 'Stop';
  for (const b of li.querySelectorAll('button[data-a]')) {
    b.hidden = !state.actions || (b.classList.contains('upd') && !a.update?.has);
  }
}

async function load() {
  try {
    const res = await fetch('/api/apps', { cache: 'no-store' });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || res.statusText);
    state = body;
    document.title = body.title;
    $('#title').textContent = body.title;
    render();
    $('#stamp').textContent = `Updated ${new Date(body.at).toLocaleTimeString()}`;
  } catch (e) {
    showMsg(`Can't reach Arcane: ${e.message}`, true);
  }
}

const CONFIRM = {
  stop: (n) => `Stop ${n}?`,
  update: (n) => `Pull new images and redeploy ${n}?`,
};

grid.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-a]');
  if (!btn) return;
  const li = btn.closest('.tile');
  const id = li.dataset.id;
  const app = state.apps.find((a) => a.id === id);
  const action = btn.dataset.a;
  if (CONFIRM[action] && !confirm(CONFIRM[action](app.name))) return;
  busy.add(id);
  fill(li, app);
  try {
    const res = await fetch(`/api/apps/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
  } catch (err) {
    showMsg(`${app.name}: ${err.message}`, true);
  } finally {
    busy.delete(id);
    await load();
  }
});

document.querySelector('.filters').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  filter = b.dataset.f;
  for (const x of document.querySelectorAll('.filters button')) x.classList.toggle('on', x === b);
  render();
});

load();
setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
