import { $, $$, h, ago, fmtBytes, fmtPct, healthStrip, icon, uptimeBars } from './common.js';

const REFRESH_MS = 10000;
let state = null;
let filter = 'all';
let editing = false;
const busy = new Set();

// ---------- API ----------

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    cache: 'no-store',
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

function showMsg(text, err = false) {
  const m = $('#msg');
  m.hidden = !text;
  m.textContent = text || '';
  m.classList.toggle('err', err);
}

async function load() {
  try {
    state = await api('/api/state');
    render();
  } catch (e) {
    showMsg(`Can't reach Arcane: ${e.message}`, true);
  }
}

// ---------- render ----------

const matches = (a) =>
  filter === 'up' ? a.status !== 'down' : filter === 'down' ? a.status === 'down' || !a.healthy : filter === 'update' ? a.update?.has : true;

function render() {
  const { apps } = state;
  document.title = state.title;
  $('#title').textContent = state.title;

  const up = apps.filter((a) => a.healthy).length;
  $('#t-up').textContent = up;
  $('#t-down').textContent = apps.length - up;
  $('#t-down').classList.toggle('bad', apps.length - up > 0);
  const upd = apps.filter((a) => a.update?.has).length;
  $('#t-upd').textContent = upd;
  $('#t-upd').classList.toggle('has', upd > 0);
  const ups = apps.map((a) => a.uptime).filter((x) => x != null);
  $('#t-uptime').textContent = ups.length ? `${(ups.reduce((a, b) => a + b, 0) / ups.length).toFixed(1)}%` : '–';

  $('#health').replaceChildren(...healthStrip(state.envs));
  renderExtras();

  const ua = $('#update-all');
  ua.hidden = !state.actions || !upd || state.job?.running;
  ua.textContent = `Update all (${upd})`;
  $('#test-alert').hidden = !state.alerts;
  $('#edit').textContent = editing ? 'Done' : 'Edit';
  document.body.classList.toggle('editing', editing);

  renderJob();

  const errs = state.errors?.map((e) => `${e.envName}: ${e.error}`).join(' · ');
  const shown = apps.filter(matches);
  if (errs) showMsg(`Couldn't read ${errs}`, true);
  else if (!apps.length) showMsg('No projects found in Arcane.');
  else if (!shown.length) showMsg('Nothing here.');
  else showMsg('');

  const multiEnv = state.envs.length > 1;
  const sections = state.groups
    .map((g, gi) => {
      const inGroup = shown.filter((a) => a.group === g);
      if (!inGroup.length && !editing) return null;
      return h('section', { class: 'group' },
        h('div', { class: 'group-head' },
          h('h3', { text: g }),
          h('span', { class: 'count', text: `${inGroup.filter((a) => a.healthy).length}/${inGroup.length}` }),
          editing && h('span', { class: 'edit-only group-move' },
            h('button', { class: 'mini', title: 'Move group up', onclick: () => moveGroup(gi, -1), disabled: gi === 0 }, '↑'),
            h('button', { class: 'mini', title: 'Move group down', onclick: () => moveGroup(gi, 1), disabled: gi === state.groups.length - 1 }, '↓'),
          ),
        ),
        h('ul', { class: 'grid' }, inGroup.map((a) => tile(a, multiEnv))),
      );
    })
    .filter(Boolean);
  $('#groups').replaceChildren(...sections);
  $('#stamp').textContent = `Updated ${new Date(state.at).toLocaleTimeString()}`;
}

function stateText(a) {
  if (busy.has(a.key)) return 'Working…';
  const count = a.total ? ` · ${a.running}/${a.total}` : '';
  if (a.status === 'down') return `Stopped${count}`;
  if (a.probe && !a.probe.ok) return `Not answering${a.probe.code ? ` (${a.probe.code})` : ''}${count}`;
  if (a.unhealthy?.length) return `Unhealthy: ${a.unhealthy.join(', ')}`;
  if (a.status === 'partial') return `Partly running${count}`;
  return `Running${count}`;
}

function tile(a, multiEnv) {
  const cls = busy.has(a.key) ? 'busy' : a.status === 'down' ? 'down' : !a.healthy || a.status === 'partial' ? 'partial' : 'up';
  const link = a.links?.[0];
  const memPct = a.memLimit ? (a.mem / a.memLimit) * 100 : 0;
  const act = (action, label, extra = '') =>
    state.actions && h('button', { class: `btn ${extra}`, onclick: () => run(a, action) }, label);

  return h('li', { class: `tile ${cls}`, 'data-key': a.key },
    h('div', { class: 'head' },
      icon(a),
      h('div', { class: 'who' },
        h('h2', { class: 'name', title: a.name, text: a.name }),
        h('p', { class: 'state' }, h('span', { class: 'dot' }), h('span', { text: stateText(a) })),
      ),
      h('span', { class: 'badges' },
        a.pinned && h('span', { class: 'pin', title: 'Pinned', text: '★' }),
        multiEnv && h('span', { class: 'env', text: a.envName }),
        a.update?.has && h('span', { class: 'badge', title: a.update.checkedAt ? `Checked ${ago(a.update.checkedAt)}` : '', text: 'Update' }),
      ),
    ),
    h('div', { class: 'meters' },
      h('div', { class: 'meter' }, h('span', { class: 'label', text: 'CPU' }), h('span', { class: 'val', text: fmtPct(a.cpu) }),
        h('span', { class: 'bar' }, h('i', { class: a.cpu > 80 ? 'hot' : '', style: `width:${Math.min(100, a.cpu || 0)}%` }))),
      h('div', { class: 'meter' }, h('span', { class: 'label', text: 'Memory' }), h('span', { class: 'val', text: fmtBytes(a.mem) }),
        h('span', { class: 'bar' }, h('i', { class: memPct > 80 ? 'hot' : '', style: `width:${Math.min(100, memPct)}%` }))),
    ),
    h('div', { class: 'uptime' },
      uptimeBars(a.days),
      h('span', { class: 'val', title: `Last 30 days${a.probe?.ms != null ? ` · answers in ${a.probe.ms} ms` : ''}`, text: a.uptime == null ? '–' : `${a.uptime}%` }),
      h('button', { class: 'mini', title: 'Show logs', onclick: () => openLogs(a) }, 'Logs'),
    ),
    h('div', { class: 'switches' },
      link && a.status !== 'down'
        ? h('a', { class: 'btn open', href: link.url, target: '_blank', rel: 'noopener', title: link.url }, 'Open')
        : h('span', { class: 'btn open', 'aria-disabled': 'true', title: link ? 'Stopped' : 'No link: add x-arcane urls to the compose file' }, 'Open'),
      act(a.status === 'down' ? 'start' : 'stop', a.status === 'down' ? 'Start' : 'Stop', a.status === 'down' ? 'start' : ''),
      act('restart', 'Restart'),
      a.update?.has && act('update', 'Update', 'upd'),
    ),
    editing && h('div', { class: 'edit-only edits' },
      h('button', { class: 'mini', title: 'Move earlier', onclick: () => move(a, -1) }, '←'),
      h('button', { class: 'mini', title: 'Move later', onclick: () => move(a, 1) }, '→'),
      h('button', { class: `mini${a.pinned ? ' on' : ''}`, title: 'Pin to the top of its group', onclick: () => togglePin(a) }, '★ Pin'),
      h('button', { class: 'mini', title: 'Change group', onclick: () => setGroup(a) }, 'Group'),
      h('button', { class: `mini${a.family ? ' on' : ''}`, title: 'Show on the family page', onclick: () => toggleFamily(a) }, a.family ? 'Family: on' : 'Family: off'),
    ),
  );
}

function renderExtras() {
  const { ollama, vpn, backups } = state.extras || {};
  const cards = [];

  if (ollama) {
    const body = ollama.error
      ? [h('p', { class: 'err', text: ollama.error })]
      : ollama.models.length
        ? ollama.models.map((m) => h('p', { class: 'row' },
            h('span', { text: m.name }),
            h('span', { class: 'mute', text: `${fmtBytes(m.vram)} on GPU${m.size && m.vram < m.size ? ` · ${Math.round((m.vram / m.size) * 100)}%` : ''}` })))
        : [h('p', { class: 'mute', text: 'Idle, no model loaded' })];
    cards.push(card('Ollama', ollama.version ? `v${ollama.version}` : '', body, ollama.error ? 'bad' : ollama.models.length ? 'up' : ''));
  }

  if (vpn) {
    let body;
    let sub = '';
    if (vpn.error) body = [h('p', { class: 'err', text: vpn.error })];
    else {
      const on = vpn.clients.filter((c) => c.connected);
      sub = `${on.length} of ${vpn.clients.length} connected`;
      body = on.length
        ? on.map((c) => h('p', { class: 'row' }, h('span', { text: c.name }), h('span', { class: 'mute', text: `↓${fmtBytes(c.rx)} ↑${fmtBytes(c.tx)}` })))
        : [h('p', { class: 'mute', text: `Nobody's connected. Last seen: ${lastSeen(vpn.clients)}` })];
    }
    cards.push(card('WireGuard', sub, body, vpn.error ? 'bad' : ''));
  }

  if (backups) {
    let body;
    let cls = '';
    if (backups.error) { body = [h('p', { class: 'err', text: backups.error })]; cls = 'bad'; }
    else {
      cls = backups.tasks.every((t) => t.healthy) ? 'up' : 'bad';
      body = backups.tasks.length
        ? backups.tasks.map((t) => h('p', { class: 'row' },
            h('span', {}, h('span', { class: `dot ${t.running ? 'busy' : t.healthy ? 'up' : 'bad'}` }), ` ${t.name}`),
            h('span', { class: 'mute', text: t.running ? 'Running now' : `${t.result === 'unknown' ? '' : `${t.result} · `}${ago(t.lastRun)}` })))
        : [h('p', { class: 'mute', text: 'No Hyper Backup tasks' })];
    }
    cards.push(card('Backups', 'Hyper Backup', body, cls));
  }

  $('#extras').replaceChildren(...cards);
  $('#extras').hidden = !cards.length;
}

const lastSeen = (clients) => {
  const t = clients.map((c) => c.lastSeen).filter(Boolean).sort().pop();
  return t ? ago(t) : 'never';
};

function card(title, sub, body, cls) {
  return h('article', { class: `card ${cls || ''}` },
    h('header', {}, h('h3', { text: title }), sub && h('span', { class: 'mute', text: sub })),
    ...body,
  );
}

function renderJob() {
  const j = state.job;
  const el = $('#job');
  if (!j || (!j.running && Date.now() - Date.parse(j.finishedAt || 0) > 5 * 60_000)) { el.hidden = true; return; }
  el.hidden = false;
  el.classList.toggle('err', !!j.failed.length && !j.running);
  el.textContent = j.running
    ? `Updating ${j.current || '…'} (${j.done.length + j.failed.length + 1} of ${j.total})`
    : `Update all done: ${j.done.length} updated${j.failed.length ? `, failed: ${j.failed.map((f) => f.name).join(', ')}` : ''}`;
}

// ---------- actions ----------

const CONFIRM = {
  stop: (n) => `Stop ${n}?`,
  restart: (n) => `Restart ${n}?`,
  update: (n) => `Pull new images and redeploy ${n}?`,
};

async function run(a, action) {
  if (CONFIRM[action] && !confirm(CONFIRM[action](a.name))) return;
  busy.add(a.key);
  render();
  try {
    await api(`/api/apps/${encodeURIComponent(a.key)}/${action}`, { method: 'POST' });
  } catch (e) {
    alert(`${a.name}: ${e.message}`);
  } finally {
    busy.delete(a.key);
    await load();
  }
}

$('#update-all').addEventListener('click', async () => {
  const names = state.apps.filter((a) => a.update?.has).map((a) => a.name);
  if (!confirm(`Update ${names.length} app${names.length > 1 ? 's' : ''}, one at a time?\n\n${names.join(', ')}`)) return;
  try {
    state.job = await api('/api/update-all', { method: 'POST' });
    render();
  } catch (e) {
    alert(e.message);
  }
});

$('#test-alert').addEventListener('click', async () => {
  try {
    await api('/api/test-alert', { method: 'POST' });
    alert('Sent. Check your phone.');
  } catch (e) {
    alert(e.message);
  }
});

// ---------- logs ----------

let logsApp = null;
async function openLogs(a) {
  logsApp = a;
  const dlg = $('#logs');
  $('#logs-title').textContent = `${a.name} logs`;
  $('#logs-body').textContent = 'Loading…';
  if (!dlg.open) dlg.showModal();
  try {
    const r = await api(`/api/apps/${encodeURIComponent(a.key)}/logs?tail=200`);
    $('#logs-body').textContent = r.lines.length ? r.lines.join('\n') : 'No log lines.';
    const pre = $('#logs-body');
    pre.scrollTop = pre.scrollHeight;
  } catch (e) {
    $('#logs-body').textContent = `Couldn't get logs: ${e.message}`;
  }
}
$('#logs-refresh').addEventListener('click', () => logsApp && openLogs(logsApp));

// ---------- editing ----------

async function saveSettings(patch) {
  try {
    await api('/api/settings', { method: 'POST', body: patch });
  } catch (e) {
    alert(`Couldn't save: ${e.message}`);
  }
  await load();
}

function move(a, dir) {
  // Reorder within the visible order of the app's group.
  const order = state.apps.map((x) => x.key);
  const groupKeys = state.apps.filter((x) => x.group === a.group && x.pinned === a.pinned).map((x) => x.key);
  const i = groupKeys.indexOf(a.key);
  const j = i + dir;
  if (j < 0 || j >= groupKeys.length) return;
  const oi = order.indexOf(groupKeys[i]);
  const oj = order.indexOf(groupKeys[j]);
  [order[oi], order[oj]] = [order[oj], order[oi]];
  saveSettings({ order });
}

function moveGroup(i, dir) {
  const g = [...state.groups];
  const j = i + dir;
  if (j < 0 || j >= g.length) return;
  [g[i], g[j]] = [g[j], g[i]];
  saveSettings({ groupOrder: g });
}

function togglePin(a) {
  const pinned = state.apps.filter((x) => x.pinned).map((x) => x.key);
  saveSettings({ pinned: a.pinned ? pinned.filter((k) => k !== a.key) : [...pinned, a.key] });
}

function toggleFamily(a) {
  const hidden = state.apps.filter((x) => !x.family).map((x) => x.key);
  saveSettings({ familyHidden: a.family ? [...hidden, a.key] : hidden.filter((k) => k !== a.key) });
}

function setGroup(a) {
  const name = prompt(`Group for ${a.name}\n(existing: ${state.groups.join(', ')})\nLeave empty to use its Arcane tag.`, a.group);
  if (name == null) return;
  saveSettings({ group: { key: a.key, name } });
}

$('#edit').addEventListener('click', () => {
  editing = !editing;
  render();
});

// ---------- filters & refresh ----------

$('.filters').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  filter = b.dataset.f;
  for (const x of $$('.filters button')) x.classList.toggle('on', x === b);
  render();
});

load();
setInterval(() => {
  if (!document.hidden && !busy.size) load();
}, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
