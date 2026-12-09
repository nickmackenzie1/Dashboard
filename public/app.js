import { $, $$, h, ago, fmtBytes, fmtPct, healthStrip, icon, spark, uptimeBars } from './common.js';

const REFRESH_MS = 10000;
let state = null;
let filter = 'all';
let editing = false;
let firstPaint = true;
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
    if ($('#details').open) renderDetails();
  } catch (e) {
    $('#verdict').textContent = "Can't reach Arcane";
    $('#subline').textContent = e.message;
  }
}

// ---------- header ----------

const list = (names) => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

function renderMasthead() {
  const { apps, envs } = state;
  const trouble = apps.filter((a) => !a.healthy);
  const v = $('#verdict');
  if (!apps.length) v.textContent = 'No apps in Arcane yet';
  else if (!trouble.length) v.textContent = "Everything's running";
  else if (trouble.length <= 3) v.textContent = `${list(trouble.map((a) => a.title))} ${trouble.length === 1 ? 'needs' : 'need'} you`;
  else v.textContent = `${trouble.length} apps need you`;
  v.classList.toggle('bad', !!trouble.length);

  const ups = apps.map((a) => a.uptime).filter((x) => x != null);
  const upd = apps.filter((a) => a.update?.has).length;
  const bits = [`${apps.length} apps on ${envs.length === 1 ? 'one machine' : `${envs.length} machines`}`];
  if (ups.length) bits.push(`${(ups.reduce((a, b) => a + b, 0) / ups.length).toFixed(1)}% up this month`);
  if (upd) bits.push(`${upd} ${upd === 1 ? 'update' : 'updates'} waiting`);
  $('#subline').textContent = bits.join(', ');
  document.title = trouble.length ? `(${trouble.length}) ${state.title}` : state.title;
  $('#title').textContent = state.title;
}

// ---------- tiles ----------

const matches = (a) => (filter === 'down' ? !a.healthy : filter === 'update' ? a.update?.has : true);

function stateText(a) {
  if (busy.has(a.key)) return 'Working…';
  const count = a.total > 1 ? ` ${a.running} of ${a.total}` : '';
  if (a.status === 'down') return 'Stopped';
  if (a.probe && !a.probe.ok) return a.probe.code ? `Not answering (${a.probe.code})` : 'Not answering';
  if (a.unhealthy?.length) return `Unhealthy: ${a.unhealthy.join(', ')}`;
  if (a.status === 'partial') return `Partly running,${count}`;
  return a.total > 1 ? `Running,${count}` : 'Running';
}

function tile(a, multiEnv, index) {
  const cls = busy.has(a.key) ? 'busy' : a.status === 'down' ? 'down' : !a.healthy || a.status === 'partial' ? 'partial' : 'up';
  const link = a.links?.[0];
  const act = (action, label, extra = '') =>
    state.actions && h('button', { class: `btn ${extra}`, onclick: () => run(a, action) }, label);
  const real = (v) => (v?.filter((x) => x != null).length > 1 ? v : null);
  const cpuVals = real(a.spark?.cpu);
  const memVals = real(a.spark?.mem);

  return h('li', { class: `tile ${cls}${firstPaint ? ' enter' : ''}`, 'data-key': a.key, style: firstPaint ? `--i:${index}` : null },
    h('div', { class: 'head' },
      icon(a, 36),
      h('div', { class: 'who' },
        h('h2', { class: 'name', title: a.title, text: a.title }),
        a.description && h('p', { class: 'desc', text: a.description }),
        h('p', { class: 'state', title: a.probe?.ms != null ? `Answered in ${a.probe.ms} ms` : null },
          h('span', { class: 'dot' }),
          h('span', { text: stateText(a) }),
          multiEnv && h('span', { class: 'where', text: a.envName }),
        ),
      ),
      h('span', { class: 'marks' },
        a.pinned && h('span', { class: 'pin', title: 'Pinned' }, '★'),
        a.update?.has && h('span', { class: 'badge', title: a.update.checkedAt ? `Found ${ago(a.update.checkedAt)}` : null, text: 'Update' }),
      ),
    ),
    h('div', { class: 'graphs' },
      h('div', { class: 'graph' },
        h('span', { class: 'label', text: 'CPU' }),
        h('span', { class: 'val num', text: fmtPct(a.cpu) }),
        spark(cpuVals || [a.cpu, a.cpu], { min: 0, max: Math.max(5, ...(cpuVals || [a.cpu || 0]).filter((x) => x != null)) * 1.15, cls: a.cpu > 80 ? 'hot' : '' }),
      ),
      h('div', { class: 'graph' },
        h('span', { class: 'label', text: 'Memory' }),
        h('span', { class: 'val num', text: fmtBytes(a.mem) }),
        spark(memVals || [a.mem, a.mem], { cls: a.memLimit && a.mem / a.memLimit > 0.8 ? 'hot' : '' }),
      ),
    ),
    h('div', { class: 'uptime' },
      h('span', { class: 'days-wrap', title: 'One bar per day for the last 30 days' }, uptimeBars(a.days)),
      h('span', { class: 'val num', text: a.uptime == null ? 'New' : `${a.uptime}%` }),
      h('button', { class: 'linkish logs-link', onclick: () => openLogs(a) }, 'Logs'),
    ),
    h('div', { class: 'switches' },
      link && a.status !== 'down'
        ? h('a', { class: 'btn primary', href: link.url, target: '_blank', rel: 'noopener', title: link.url }, 'Open')
        : h('span', { class: 'btn primary', 'aria-disabled': 'true', title: link ? 'Start it first' : 'No link yet. Try Fill in details.' }, 'Open'),
      a.update?.has && act('update', 'Update', 'accent'),
      act(a.status === 'down' ? 'start' : 'stop', a.status === 'down' ? 'Start' : 'Stop', a.status === 'down' ? 'go' : 'quiet'),
      act('restart', 'Restart', 'quiet'),
    ),
    editing && h('div', { class: 'edits' },
      h('button', { class: 'mini', title: 'Move earlier', 'aria-label': 'Move earlier', onclick: () => move(a, -1) }, '←'),
      h('button', { class: 'mini', title: 'Move later', 'aria-label': 'Move later', onclick: () => move(a, 1) }, '→'),
      h('button', { class: `mini${a.pinned ? ' on' : ''}`, onclick: () => togglePin(a) }, a.pinned ? 'Pinned' : 'Pin'),
      h('button', { class: 'mini', onclick: () => setGroup(a) }, 'Group'),
      h('button', { class: 'mini', onclick: () => editDetails(a) }, 'Details'),
      h('button', { class: `mini${a.family ? ' on' : ''}`, onclick: () => toggleFamily(a) }, a.family ? 'On family page' : 'Not on family page'),
    ),
  );
}

// Swap only the elements that changed, so nothing flickers on refresh.
// Note: event handlers aren't part of outerHTML, so a reused element keeps its old handlers,
// which still point at the same app key.
function patch(container, next, attr) {
  const old = new Map([...container.children].map((el) => [el.getAttribute(attr), el]));
  next.forEach((el, i) => {
    const prev = old.get(el.getAttribute(attr));
    old.delete(el.getAttribute(attr));
    if (prev && prev !== el && prev.outerHTML === el.outerHTML) el = prev;
    else if (prev && prev !== el) prev.replaceWith(el);
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
  });
  for (const el of old.values()) el.remove();
}

function render() {
  renderMasthead();
  $('#health').replaceChildren(...healthStrip(state.envs));
  renderExtras();
  renderJob();

  const upd = state.apps.filter((a) => a.update?.has).length;
  const ua = $('#update-all');
  ua.hidden = !state.actions || !upd || state.job?.running;
  ua.textContent = upd === 1 ? 'Update 1 app' : `Update ${upd} apps`;
  $('#test-alert').hidden = !state.alerts;
  $('#edit').textContent = editing ? 'Done' : 'Edit';
  document.body.classList.toggle('editing', editing);

  const need = state.needsDetails?.length || 0;
  $('#details-notice').hidden = !need || state.details?.running || !!state.details?.results?.length;
  $('#details-notice-text').textContent = `${need} ${need === 1 ? 'app is' : 'apps are'} missing an icon, description or link.`;
  $('#details-again').hidden = !editing;

  const errs = state.errors?.map((e) => `${e.envName}: ${e.error}`).join('; ');
  const shown = state.apps.filter(matches);
  if (errs) showMsg(`Couldn't read ${errs}`, true);
  else if (!state.apps.length) showMsg('Arcane has no projects yet. Deploy one and it shows up here.');
  else if (!shown.length) showMsg(filter === 'down' ? 'Nothing needs you right now.' : 'No updates waiting.');
  else showMsg('');

  const multiEnv = state.envs.length > 1;
  const groupsEl = $('#groups');
  const existing = new Map([...groupsEl.children].map((el) => [el.dataset.group, el]));
  let i = 0;
  const sections = state.groups
    .map((g, gi) => {
      const inGroup = shown.filter((a) => a.group === g);
      if (!inGroup.length && !editing) return null;
      const sec = existing.get(g) || h('section', { class: 'group', 'data-group': g }, h('div', { class: 'group-head' }), h('ul', { class: 'grid' }));
      const ok = inGroup.filter((a) => a.healthy).length;
      sec.firstChild.replaceChildren(...[
        h('h3', { text: g }),
        h('span', { class: `count num${ok < inGroup.length ? ' bad' : ''}`, text: `${ok}/${inGroup.length}` }),
        editing && h('span', { class: 'group-move' },
          h('button', { class: 'mini', 'aria-label': 'Move group up', onclick: () => moveGroup(gi, -1), disabled: gi === 0 }, '↑'),
          h('button', { class: 'mini', 'aria-label': 'Move group down', onclick: () => moveGroup(gi, 1), disabled: gi === state.groups.length - 1 }, '↓'),
        ),
      ].filter(Boolean));
      patch(sec.lastChild, inGroup.map((a) => tile(a, multiEnv, i++)), 'data-key');
      return sec;
    })
    .filter(Boolean);
  patch(groupsEl, sections, 'data-group');
  $('#stamp').textContent = `Checked at ${new Date(state.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`;
  firstPaint = false;
}

// ---------- service cards ----------

function renderExtras() {
  const { ollama, vpn, backups } = state.extras || {};
  const cards = [];

  if (ollama) {
    const body = ollama.error
      ? [h('p', { class: 'err', text: `Can't reach Ollama: ${ollama.error}` })]
      : ollama.models.length
        ? ollama.models.map((m) => h('p', { class: 'row' },
            h('span', { text: m.name }),
            h('span', { class: 'mute num', text: `${fmtBytes(m.vram)} on GPU` })))
        : [h('p', { class: 'mute', text: 'Idle. No model loaded.' })];
    cards.push(card('Ollama', ollama.version ? `Version ${ollama.version}` : '', body, ollama.error ? 'bad' : ''));
  }

  if (vpn) {
    let body;
    let sub = '';
    if (vpn.error) body = [h('p', { class: 'err', text: `Can't reach wg-easy: ${vpn.error}` })];
    else {
      const on = vpn.clients.filter((c) => c.connected);
      sub = `${on.length} of ${vpn.clients.length} connected`;
      body = on.length
        ? on.map((c) => h('p', { class: 'row' }, h('span', { text: c.name }), h('span', { class: 'mute num', text: `${fmtBytes(c.rx)} in, ${fmtBytes(c.tx)} out` })))
        : [h('p', { class: 'mute', text: `Nobody's connected. Last seen ${lastSeen(vpn.clients)}.` })];
    }
    cards.push(card('VPN', sub, body, vpn.error ? 'bad' : ''));
  }

  if (backups) {
    let body;
    let cls = '';
    if (backups.error) { body = [h('p', { class: 'err', text: `Can't reach the Synology: ${backups.error}` })]; cls = 'bad'; }
    else {
      cls = backups.tasks.every((t) => t.healthy) ? '' : 'bad';
      body = backups.tasks.length
        ? backups.tasks.map((t) => h('p', { class: 'row' },
            h('span', {}, h('span', { class: `dot ${t.running ? 'busy' : t.healthy ? 'up' : 'bad'}` }), ` ${t.name}`),
            h('span', { class: `num ${t.healthy || t.running ? 'mute' : 'err'}`, text: t.running ? 'Running now' : t.healthy ? ago(t.lastRun) : t.stale && /done|success/.test(t.result) ? `Late, last ${ago(t.lastRun)}` : `Failed ${ago(t.lastRun)}` })))
        : [h('p', { class: 'mute', text: 'No Hyper Backup tasks found.' })];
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
    ? `Updating ${j.current || '…'}, ${j.done.length + j.failed.length + 1} of ${j.total}`
    : `Finished updating. ${j.done.length} updated${j.failed.length ? `, ${j.failed.map((f) => f.name).join(', ')} failed` : ''}.`;
}

// ---------- actions ----------

const CONFIRM = {
  stop: (n) => `Stop ${n}?`,
  restart: (n) => `Restart ${n}?`,
  update: (n) => `Download the new version of ${n} and restart it?`,
};

async function run(a, action) {
  if (CONFIRM[action] && !confirm(CONFIRM[action](a.title))) return;
  busy.add(a.key);
  render();
  try {
    await api(`/api/apps/${encodeURIComponent(a.key)}/${action}`, { method: 'POST' });
  } catch (e) {
    alert(`${a.title}: ${e.message}`);
  } finally {
    busy.delete(a.key);
    await load();
  }
}

$('#update-all').addEventListener('click', async () => {
  const names = state.apps.filter((a) => a.update?.has).map((a) => a.title);
  if (!confirm(`Update ${list(names)}, one at a time?`)) return;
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
    alert('Test alert sent. Check your phone.');
  } catch (e) {
    alert(e.message);
  }
});

// ---------- logs ----------

let logsApp = null;
async function openLogs(a) {
  logsApp = a;
  const dlg = $('#logs');
  $('#logs-title').textContent = `${a.title} logs`;
  $('#logs-body').textContent = 'Loading…';
  if (!dlg.open) dlg.showModal();
  try {
    const r = await api(`/api/apps/${encodeURIComponent(a.key)}/logs?tail=200`);
    const pre = $('#logs-body');
    pre.textContent = r.lines.length ? r.lines.join('\n') : 'Nothing logged yet.';
    pre.scrollTop = pre.scrollHeight;
  } catch (e) {
    $('#logs-body').textContent = `Couldn't get logs: ${e.message}`;
  }
}
$('#logs-refresh').addEventListener('click', () => logsApp && openLogs(logsApp));

// ---------- fill in details ----------

const picks = new Map(); // key -> { field: bool }
const edits = new Map(); // key -> { title, description, group }

async function startDetails(body = {}) {
  picks.clear();
  edits.clear();
  $('#details').showModal();
  try {
    state.details = await api('/api/details/suggest', { method: 'POST', body });
  } catch (e) {
    state.details = { error: e.message, results: [] };
  }
  renderDetails();
  pollDetails();
}

function pollDetails() {
  if (!state.details?.running) return;
  setTimeout(async () => {
    try {
      state = await api('/api/state');
      renderDetails();
      render();
    } catch {}
    pollDetails();
  }, 1500);
}

$('#details-start').addEventListener('click', () => startDetails());
$('#details-again').addEventListener('click', () => startDetails({ all: true }));

const FIELD_LABEL = { title: 'Name', icon: 'Icon', description: 'Description', group: 'Group', link: 'Link', family: 'Family page' };

function renderDetails() {
  const d = state.details;
  const body = $('#details-body');
  const foot = $('#details-foot');
  if (!d) { body.replaceChildren(h('p', { class: 'mute', text: 'Nothing to review.' })); foot.replaceChildren(); return; }
  if (d.error) { body.replaceChildren(h('p', { class: 'err', text: d.error })); foot.replaceChildren(); return; }

  // Don't rebuild the form while someone's typing in it.
  if (!d.running && body.dataset.done === d.finishedAt && body.contains(document.activeElement)) return;

  const rows = d.results.filter((r) => Object.keys(r.changes).length || r.error);
  const quiet = d.results.length - rows.length;
  const kids = [];
  if (d.running) {
    kids.push(h('div', { class: 'progress' },
      h('p', {}, h('span', { text: `Looking at ${d.current || '…'}` }), h('span', { class: 'mute num', text: `${d.done} of ${d.total}` })),
      h('span', { class: 'bar' }, h('i', { style: `width:${(d.done / Math.max(1, d.total)) * 100}%` })),
      !state.ollama && h('p', { class: 'mute', text: 'Ollama isn’t set up, so descriptions come from each app’s own page.' }),
    ));
  }
  for (const r of rows) {
    const app = state.apps.find((a) => a.key === r.key) || { name: r.name };
    const p = picks.get(r.key) || Object.fromEntries(Object.keys(r.changes).map((k) => [k, true]));
    picks.set(r.key, p);
    const e = edits.get(r.key) || {};
    edits.set(r.key, e);
    const fields = Object.entries(r.changes).map(([field, val]) => {
      const id = `f-${r.key}-${field}`.replace(/[^a-z0-9-]/gi, '_');
      let shown;
      if (field === 'title') shown = h('input', { class: 'field short', value: e.title ?? val, 'aria-label': `Name for ${r.name}`, oninput: (ev) => { e.title = ev.target.value; } });
      else if (field === 'icon') shown = h('span', { class: 'icon-pair' }, icon({ name: r.name, icon: r.current.icon }, 24), h('span', { class: 'mute', text: 'becomes' }), icon({ name: r.name, icon: val }, 24));
      else if (field === 'description') shown = h('input', { class: 'field', value: e.description ?? val, 'aria-label': `Description for ${r.name}`, oninput: (ev) => { e.description = ev.target.value; } });
      else if (field === 'group') shown = h('input', { class: 'field short', value: e.group ?? val, list: 'group-names', 'aria-label': `Group for ${r.name}`, oninput: (ev) => { e.group = ev.target.value; } });
      else if (field === 'link') shown = h('span', { class: 'num link-text', text: val });
      else if (field === 'family') shown = h('span', { text: val ? 'Show it' : 'Hide it' });
      return h('div', { class: 'change' },
        h('input', { type: 'checkbox', id, checked: p[field], onchange: (ev) => { p[field] = ev.target.checked; updateApplyButton(); } }),
        h('label', { class: 'change-label', for: id, text: FIELD_LABEL[field] }),
        shown,
      );
    });
    kids.push(h('article', { class: 'suggestion' },
      h('header', {}, icon({ name: r.name, icon: r.changes.icon || app.icon }, 30),
        h('div', {}, h('h3', { text: r.current.title || r.name }), r.sources.length ? h('p', { class: 'mute', text: `Found using ${list(r.sources)}` }) : null)),
      ...fields,
      r.error && h('p', { class: 'err small', text: r.error }),
    ));
  }
  if (!d.running && !rows.length) kids.push(h('p', { class: 'mute', text: 'Every app already looks right. Nothing to change.' }));
  if (!d.running && quiet && rows.length) kids.push(h('p', { class: 'mute small', text: `${quiet} other ${quiet === 1 ? 'app looks' : 'apps look'} right already.` }));
  kids.push(h('datalist', { id: 'group-names' }, state.groups.map((g) => h('option', { value: g }))));
  body.replaceChildren(...kids);
  body.dataset.done = d.finishedAt || '';

  foot.replaceChildren(
    h('button', { class: 'btn quiet', onclick: dismissDetails, disabled: d.running }, 'Skip these'),
    h('button', { class: 'btn primary', id: 'details-apply', onclick: applyDetails, disabled: d.running }, d.running ? 'Looking…' : 'Apply'),
  );
  updateApplyButton();
}

function chosen() {
  const out = [];
  for (const r of state.details?.results || []) {
    const p = picks.get(r.key) || {};
    const e = edits.get(r.key) || {};
    const item = { key: r.key };
    for (const [field, val] of Object.entries(r.changes)) {
      if (p[field]) item[field] = e[field] ?? val;
    }
    out.push(item);
  }
  return out;
}

function updateApplyButton() {
  const b = $('#details-apply');
  if (!b || state.details?.running) return;
  const n = chosen().reduce((s, x) => s + Object.keys(x).length - 1, 0);
  b.textContent = n ? `Apply ${n} ${n === 1 ? 'change' : 'changes'}` : 'Done';
}

async function applyDetails() {
  try {
    await api('/api/settings', { method: 'POST', body: { details: chosen() } });
    await api('/api/details/clear', { method: 'POST' });
    $('#details').close();
    await load();
  } catch (e) {
    alert(`Couldn't save: ${e.message}`);
  }
}

async function dismissDetails() {
  await api('/api/settings', { method: 'POST', body: { details: (state.details?.results || []).map((r) => ({ key: r.key })) } });
  await api('/api/details/clear', { method: 'POST' });
  $('#details').close();
  await load();
}

// ---------- editing ----------

async function saveSettings(patchBody) {
  try {
    await api('/api/settings', { method: 'POST', body: patchBody });
  } catch (e) {
    alert(`Couldn't save: ${e.message}`);
  }
  await load();
}

function move(a, dir) {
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
  const name = prompt(`Group for ${a.title}. Current groups: ${state.groups.join(', ')}. Leave empty to use its Arcane tag.`, a.group);
  if (name == null) return;
  saveSettings({ group: { key: a.key, name } });
}

function editDetails(a) {
  const title = prompt(`Name to show for ${a.name}`, a.title || '');
  if (title == null) return;
  const description = prompt(`Description for ${a.title}`, a.description || '');
  if (description == null) return;
  const link = prompt(`Link for ${a.title}`, a.links?.[0]?.url || '');
  if (link == null) return;
  const iconIn = prompt(`Icon for ${a.title}: an image address, or a selfh.st icon name like "immich"`, a.icon || '');
  if (iconIn == null) return;
  const iconUrl = iconIn && !/^https?:/i.test(iconIn) ? `https://cdn.jsdelivr.net/gh/selfhst/icons@main/svg/${iconIn.trim().toLowerCase()}.svg` : iconIn;
  saveSettings({ meta: { key: a.key, title, description, link, icon: iconUrl } });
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
  if (!document.hidden && !busy.size && !state?.details?.running && !$('#details').open) load();
}, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
