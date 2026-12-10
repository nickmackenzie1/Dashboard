import { $, $$, h, ago, fmtBytes } from './common.js';

let state = null;
let filter = 'all';
const open = new Set(); // cards with "other sizes" expanded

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

const fmtParams = (n) => (n == null ? null : n >= 1e9 ? `${+(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B` : `${Math.round(n / 1e6)}M`);
const fmtCtx = (n) => (n == null ? null : n >= 1000 ? `${Math.round(n / 1024)}K` : String(n));
const GB = 1024 ** 3;
const fmtGB = (b) => (b == null ? '–' : `${(b / GB).toFixed(b >= 10 * GB ? 0 : 1)} GB`);
const list = (names) => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const VERDICT = {
  gpu: ['Fits in GPU', 'up'],
  offload: ['Runs with RAM offload', 'partial'],
  'too-big': ['Too big', 'down'],
  unknown: ['Size unknown', 'partial'],
};

async function load() {
  try {
    state = await api('/api/models');
    render();
  } catch (e) {
    $('#verdict').textContent = "Can't load models";
    $('#checked').textContent = e.message;
  }
  schedule();
}

let timer;
function schedule() {
  clearTimeout(timer);
  const busy = state?.check?.running || Object.values(state?.pulls || {}).some((p) => !p.done);
  timer = setTimeout(load, busy ? 1200 : 30000);
}

// ---------- header & hardware ----------

function renderTop() {
  const cards = state.cards;
  const gpu = cards.filter((c) => c.fit.verdict === 'gpu').length;
  const off = cards.filter((c) => c.fit.verdict === 'offload').length;
  const v = $('#verdict');
  if (!state.lastCheck && !state.check.running) v.textContent = 'No check yet';
  else if (!cards.length) v.textContent = 'Nothing new right now';
  else if (gpu) v.textContent = `${gpu} new ${gpu === 1 ? 'model fits' : 'models fit'} your GPU`;
  else if (off) v.textContent = `${off} new ${off === 1 ? 'model runs' : 'models run'} with RAM offload`;
  else v.textContent = 'New models, but all too big';

  $('#checked').textContent = state.check.running
    ? 'Checking now.'
    : state.lastCheck
      ? `Checked ${ago(state.lastCheck)}. Next check ${ago(state.nextCheck)}.`
      : 'Checks once a day.';
  $('#check-now').hidden = state.check.running;

  const c = $('#checking');
  c.hidden = !state.check.running;
  c.textContent = state.check.running ? `Looking at ${state.check.current || '…'}` : '';

  const bad = Object.entries(state.sources || {}).filter(([, s]) => !s.ok);
  const names = { hf: 'Hugging Face', ollama: 'the Ollama library' };
  $('#sources').hidden = !bad.length;
  $('#sources').textContent = bad.map(([k, s]) => `Couldn't read ${names[k] || k}: ${s.error}`).join(' ');

  const hw = state.hardware;
  const cell = (label, value, sub, pct) =>
    h('div', { class: 'meter' },
      h('span', { class: 'label', text: label }),
      h('span', { class: 'val num', text: value }),
      pct != null ? h('span', { class: 'bar' }, h('i', { class: pct > 85 ? 'hot' : '', style: `width:${Math.min(100, pct)}%` })) : h('span', { class: 'bar' }),
      sub && h('span', { class: 'hw-sub', text: sub }),
    );
  const ramUsed = hw.ramUsed;
  $('#hw').replaceChildren(
    h('div', { class: 'env-name' }, h('b', { text: 'The box' }), h('span', { text: hw.live ? 'Live from Arcane' : 'From Panel’s settings' })),
    h('div', { class: 'cells' },
      cell('GPU memory', fmtGB(hw.vramTotal), `${hw.gpu}${hw.vramUsedByOllama ? `, ${fmtGB(hw.vramUsedByOllama)} in use by Ollama` : ''}`, (hw.vramUsedByOllama / hw.vramTotal) * 100),
      cell('Memory', ramUsed != null ? `${fmtGB(hw.ramTotal - ramUsed)} free` : fmtGB(hw.ramTotal), `of ${fmtGB(hw.ramTotal)}, shared with the other apps`, ramUsed != null ? (ramUsed / hw.ramTotal) * 100 : null),
      cell('Disk', hw.diskFree != null ? `${fmtGB(hw.diskFree)} free` : fmtGB(hw.diskTotal), `of ${fmtGB(hw.diskTotal)}`, hw.diskFree != null ? ((hw.diskTotal - hw.diskFree) / hw.diskTotal) * 100 : null),
      cell('For models', fmtGB(hw.vramBudget + hw.ramBudget), `${fmtGB(hw.vramBudget)} GPU + ${fmtGB(hw.ramBudget)} RAM`, null),
    ),
  );
}

// ---------- new model cards ----------

const matches = (c) =>
  filter === 'gpu' ? c.fit.verdict === 'gpu' : filter === 'offload' ? c.fit.verdict === 'offload' : filter === 'upgrade' ? !!c.upgradeOver : true;

function sourceLine(c) {
  if (c.source === 'ollama') return 'Ollama library';
  const who = c.repo.split('/')[0];
  return `${who} on Hugging Face`;
}

function card(c) {
  const [label, tone] = VERDICT[c.fit.verdict] || VERDICT.unknown;
  const p = state.pulls[c.pullAs];
  const pulling = p && !p.done;
  const facts = [
    ['Size', [fmtParams(c.fit.params || c.params), c.fit.moe ? `MoE${c.fit.active ? `, ${fmtParams(c.fit.active)} active` : ''}` : null].filter(Boolean).join(', ') || 'Not listed'],
    ['Context', fmtCtx(c.context) || 'Not listed'],
    ['Reads images', c.vision ? 'Yes' : 'No'],
    ['License', c.license || 'Not listed'],
  ];
  const s = c.summary;

  return h('li', { class: `model ${tone}`, 'data-id': c.id },
    h('header', { class: 'model-head' },
      h('div', {},
        h('h2', { class: 'model-name', text: c.name }),
        h('p', { class: 'mute small', text: `${sourceLine(c)}, ${ago(c.created)}` }),
      ),
      h('span', { class: `fit-pill ${tone}`, text: label }),
    ),
    c.upgradeOver && h('p', { class: 'upgrade', text: `Upgrade over ${list(c.upgradeOver)}` }),
    h('p', { class: 'summary', text: s ? s.text : 'Summary coming at the next check.' }),
    s?.model && h('p', { class: 'mute small', text: `Written by ${s.model} from the model card only.${s.droppedSentences ? ' Panel removed a sentence it couldn’t check against the card.' : ''}` }),
    h('dl', { class: 'facts' }, facts.map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: v })))),
    c.fit.quant && h('div', { class: 'best' },
      h('p', { class: 'best-head' },
        h('span', { text: c.fit.verdict === 'too-big' ? 'Smallest file' : 'Best for your box' }),
        h('span', { class: 'num', text: `${c.fit.quant}, ${fmtGB(c.fit.size)}` }),
      ),
      h('p', { class: 'mute small', text: c.fit.note }),
      c.fit.command && h('div', { class: 'cmd' },
        h('code', { class: 'num', text: c.fit.command }),
        h('button', { class: 'btn quiet', onclick: (e) => copy(c.fit.command, e.currentTarget) }, 'Copy'),
      ),
    ),
    !c.fit.quant && h('p', { class: 'mute small', text: c.fit.note }),
    pulling && h('div', { class: 'pull-progress' },
      h('p', {}, h('span', { text: p.status }), h('span', { class: 'num mute', text: p.total ? `${fmtGB(p.completed)} of ${fmtGB(p.total)}` : '' })),
      h('span', { class: 'bar' }, h('i', { style: `width:${p.total ? (p.completed / p.total) * 100 : 2}%` })),
    ),
    p?.done && p.error && h('p', { class: 'err small', text: `Pull failed: ${p.error}` }),
    h('div', { class: 'switches' },
      c.installed
        ? h('span', { class: 'btn primary', 'aria-disabled': 'true' }, 'Installed')
        : c.fit.verdict !== 'too-big' && c.pullAs && !c.fit.split &&
          h('button', { class: 'btn primary', disabled: pulling || !state.ollama, onclick: () => pullModel(c.pullAs, c.fit.size) }, pulling ? 'Pulling…' : `Pull ${c.fit.quant}`),
      c.fit.alternatives?.length > 0 && h('button', { class: 'btn quiet', onclick: () => { open.has(c.id) ? open.delete(c.id) : open.add(c.id); render(); } }, open.has(c.id) ? 'Hide other files' : 'Other files'),
      h('a', { class: 'btn quiet', href: c.url, target: '_blank', rel: 'noopener' }, 'Model page'),
      h('button', { class: 'btn quiet', onclick: () => dismiss(c) }, 'Hide'),
    ),
    open.has(c.id) && h('ul', { class: 'alts' },
      c.fit.alternatives.map((a) => h('li', {},
        h('span', { class: 'num', text: a.name }),
        h('span', { class: 'num mute', text: fmtGB(a.size) }),
        h('span', { class: `small ${a.where === 'gpu' ? 'ok' : a.where === 'offload' ? 'meh' : 'err'}`, text: a.where === 'gpu' ? 'Fits in GPU' : a.where === 'offload' ? 'RAM offload' : 'Too big' }),
      )),
    ),
  );
}

// ---------- installed ----------

function installedRow(m) {
  const p = state.pulls[m.name];
  const bits = [m.params, m.quant, m.moe ? 'MoE' : null, m.context ? `${fmtCtx(m.context)} context` : null, m.vision ? 'reads images' : null].filter(Boolean);
  return h('li', { class: 'inst' },
    h('div', { class: 'inst-main' },
      h('p', { class: 'inst-name' }, h('span', { class: 'num', text: m.name }), m.loaded && h('span', { class: 'badge', text: 'Loaded' })),
      h('p', { class: 'mute small', text: bits.join(', ') }),
    ),
    h('div', { class: 'inst-facts' },
      h('span', { class: 'num', text: fmtGB(m.size) }),
      h('span', { class: 'mute small', text: m.lastUsed ? `Used ${ago(m.lastUsed)}` : 'Not used since Panel started watching' }),
      h('span', { class: 'mute small', text: m.pulledAt ? `Pulled ${ago(m.pulledAt)}` : '' }),
    ),
    p && !p.done
      ? h('span', { class: 'mute small', text: p.status })
      : h('button', { class: 'btn quiet', onclick: () => deleteModel(m) }, 'Delete'),
  );
}

// ---------- render ----------

function render() {
  renderTop();
  const shown = state.cards.filter(matches);
  const msg = $('#msg');
  msg.hidden = !!shown.length;
  msg.textContent = !state.cards.length
    ? state.check.running ? 'Checking Hugging Face and the Ollama library…' : 'No notable new models in the last few weeks. Panel checks again tomorrow.'
    : 'None of the new models match that filter.';
  $('#cards').replaceChildren(...shown.map(card));

  const inst = state.installed;
  const err = $('#installed-err');
  if (inst?.error) {
    err.hidden = false;
    err.textContent = `Can't reach Ollama: ${inst.error}`;
    $('#installed').replaceChildren();
    $('#installed-count').textContent = '';
  } else {
    err.hidden = true;
    $('#installed').replaceChildren(...inst.map(installedRow));
    const total = inst.reduce((s, m) => s + (m.size || 0), 0);
    $('#installed-count').textContent = `${inst.length} ${inst.length === 1 ? 'model' : 'models'}, ${fmtGB(total)}`;
  }
  $('#pref-all').checked = !!state.prefs.includeAll;
  $('#pref-uncensored').checked = !!state.prefs.allowUncensored;
  $('#stamp').textContent = `Updated at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

// ---------- actions ----------

async function copy(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Select and copy';
  }
  setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
}

async function pullModel(name, size) {
  if (!confirm(`Download ${name} (${fmtGB(size)}) into Ollama?`)) return;
  try {
    await api('/api/models/pull', { method: 'POST', body: { model: name } });
  } catch (e) {
    alert(e.message);
  }
  load();
}

async function deleteModel(m) {
  if (!confirm(`Delete ${m.name} from Ollama? This frees ${fmtGB(m.size)}. You can pull it again later.`)) return;
  try {
    await api('/api/models/delete', { method: 'POST', body: { model: m.name } });
  } catch (e) {
    alert(e.message);
  }
  load();
}

async function dismiss(c) {
  await api('/api/models/dismiss', { method: 'POST', body: { id: c.id } }).catch(() => {});
  load();
}

$('#check-now').addEventListener('click', async () => {
  try {
    await api('/api/models/check', { method: 'POST' });
  } catch (e) {
    alert(e.message);
  }
  load();
});

for (const [id, key] of [['#pref-all', 'modelsIncludeAll'], ['#pref-uncensored', 'modelsAllowUncensored']]) {
  $(id).addEventListener('change', (e) => api('/api/settings', { method: 'POST', body: { [key]: e.target.checked } }).catch((err) => alert(err.message)));
}

$('#fit-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  filter = b.dataset.f;
  for (const x of $$('#fit-filter button')) x.classList.toggle('on', x === b);
  render();
});

document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
load();
