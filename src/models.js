// Models page: what's installed in Ollama, what's new on Hugging Face and the Ollama
// library, and whether each new model can run on the box.
import { cfg } from './config.js';
import { systemStats } from './arcane.js';
import * as store from './store.js';
import * as settings from './settings.js';

const GB = 1024 ** 3;
const DAY = 86_400_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cache; // persisted in /data/models.json

export async function init() {
  cache = await store.load('models', {});
  cache.cards ||= {}; // id -> card (raw facts; fit is worked out on each request)
  cache.seen ||= {}; // source id -> lastModified we already processed
  cache.summaries ||= {}; // card id -> { text, model, at, grounded }
  cache.usage ||= {}; // ollama model name -> last time Panel saw it loaded
  cache.shows ||= {}; // digest -> /api/show facts
  cache.dismissed ||= [];
  cache.sources ||= {};
  // First check shortly after start if the last one was long ago.
  setTimeout(() => maybeCheck(), 30_000);
  setInterval(() => maybeCheck(), 60 * 60_000);
}

const save = () => store.save('models', cache, 1000);

// ---------- Ollama ----------

async function ollama(path, { method = 'GET', body, timeout = 10_000 } = {}) {
  if (!cfg.ollamaUrl) throw new Error('OLLAMA_URL is not set');
  const res = await fetch(`${cfg.ollamaUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { return text; }
}

// Called from the monitor loop: remember when each model was last loaded,
// since Ollama itself doesn't keep a "last used" date.
export async function trackUsage() {
  if (!cfg.ollamaUrl || !cache) return;
  try {
    const ps = await ollama('/api/ps', { timeout: 4000 });
    const now = new Date().toISOString();
    for (const m of ps.models || []) cache.usage[m.name] = now;
    if ((ps.models || []).length) save();
  } catch {}
}

async function showFacts(m) {
  const key = m.digest || m.name;
  if (cache.shows[key]) return cache.shows[key];
  try {
    const s = await ollama('/api/show', { method: 'POST', body: { model: m.name, name: m.name } });
    const info = s.model_info || {};
    const arch = info['general.architecture'] || s.details?.family || '';
    const ctxKey = Object.keys(info).find((k) => k.endsWith('.context_length'));
    const experts = Object.keys(info).find((k) => k.endsWith('.expert_count'));
    const facts = {
      capabilities: s.capabilities || [],
      context: ctxKey ? info[ctxKey] : null,
      params: info['general.parameter_count'] || null,
      arch,
      moe: !!(experts && info[experts] > 1) || /moe/i.test(arch),
      license: (s.license || '').split('\n')[0].slice(0, 80) || null,
    };
    cache.shows[key] = facts;
    save();
    return facts;
  } catch {
    return {};
  }
}

export async function installed() {
  const [tags, ps] = await Promise.all([ollama('/api/tags'), ollama('/api/ps').catch(() => ({ models: [] }))]);
  const loaded = new Map((ps.models || []).map((m) => [m.name, m]));
  const list = await Promise.all(
    (tags.models || []).map(async (m) => {
      const f = await showFacts(m);
      const l = loaded.get(m.name);
      return {
        name: m.name,
        size: m.size,
        pulledAt: m.modified_at || null,
        lastUsed: l ? new Date().toISOString() : cache.usage[m.name] || null,
        loaded: !!l,
        vram: l?.size_vram ?? null,
        family: m.details?.family || f.arch || null,
        params: m.details?.parameter_size || (f.params ? fmtParams(f.params) : null),
        quant: m.details?.quantization_level || null,
        vision: (f.capabilities || []).includes('vision'),
        tools: (f.capabilities || []).includes('tools'),
        thinking: (f.capabilities || []).includes('thinking'),
        embedding: (f.capabilities || []).includes('embedding'),
        context: f.context || null,
        moe: !!f.moe,
      };
    }),
  );
  return list.sort((a, b) => (b.lastUsed || b.pulledAt || '').localeCompare(a.lastUsed || a.pulledAt || ''));
}

// ---------- hardware ----------

export async function hardware() {
  const hw = cfg.hw;
  const out = {
    gpu: hw.gpuName,
    vramTotal: hw.vramGB * GB,
    vramUsedByOllama: 0,
    ramTotal: hw.ramGB * GB,
    ramUsed: null,
    ramFree: null,
    ramUsedByOllama: 0,
    diskTotal: hw.diskGB * GB,
    diskFree: null,
    threads: hw.threads,
    live: false,
  };
  try {
    const s = await systemStats(hw.envId);
    if (s.memTotal) { out.ramTotal = s.memTotal; out.ramUsed = s.memUsed; out.ramFree = s.memTotal - s.memUsed; out.live = true; }
    if (s.diskTotal) { out.diskTotal = s.diskTotal; out.diskFree = s.diskTotal - s.diskUsed; }
    const g = (s.gpus || [])[0];
    if (g?.total) { out.vramTotal = g.total; out.gpu = g.name || out.gpu; }
    if (s.cpuCount) out.threads = s.cpuCount;
  } catch {}
  try {
    const ps = await ollama('/api/ps', { timeout: 4000 });
    for (const m of ps.models || []) {
      out.vramUsedByOllama += m.size_vram || 0;
      out.ramUsedByOllama += Math.max(0, (m.size || 0) - (m.size_vram || 0));
    }
  } catch {}
  // What a new model could use. Ollama unloads the current model first, so its memory counts as free.
  const VRAM_OVERHEAD = 0.6 * GB; // Vulkan driver and compute buffers
  out.vramBudget = Math.max(0, out.vramTotal - VRAM_OVERHEAD);
  const freeRam = out.ramFree != null ? out.ramFree + out.ramUsedByOllama : out.ramTotal - hw.reserveGB * GB;
  out.ramBudget = Math.max(0, freeRam - 4 * GB); // headroom so the other apps don't get squeezed
  return out;
}

// ---------- fit ----------

const fmtParams = (n) => (n >= 1e9 ? `${+(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B` : `${Math.round(n / 1e6)}M`);
const fmtGB = (b) => `${(b / GB).toFixed(b >= 10 * GB ? 0 : 1)} GB`;

// Memory a quant needs at an 8K context: the weights, plus KV cache and compute buffers.
const need = (size) => size * 1.05 + 0.8 * GB;

// Picks the quant to grab for this box and says whether it fits.
export function fit(card, hw) {
  const quants = (card.quants || []).filter((q) => q.size > 0);
  if (!quants.length) return { verdict: 'unknown', note: 'The file sizes aren’t listed, so Panel can’t tell yet.' };
  const params = card.params || null;
  for (const q of quants) {
    const p = q.params || params;
    q.bpw = p ? (q.size * 8) / p : bitsFromName(q.name);
    q.isMoe = q.moe ?? card.moe;
  }
  const gpu = hw.vramBudget;
  const all = gpu + hw.ramBudget;
  const single = (q) => !q.parts || q.parts <= 1;
  // Prefer the bigger model first (Ollama cards list several sizes), then the better quant.
  const pSize = (q) => q.params || params || 0;
  const byBpw = (a, b) => pSize(b) - pSize(a) || b.bpw - a.bpw;
  const near48 = (a, b) => pSize(b) - pSize(a) || Math.abs(a.bpw - 4.8) - Math.abs(b.bpw - 4.8) || (b.ud ? 1 : 0) - (a.ud ? 1 : 0);
  const pick = (list, fn) => list.filter(single).sort(fn)[0] || list.sort(fn)[0];

  let choice;
  let verdict;
  // 1. Good quality entirely on the GPU, leaving a little room for longer chats.
  const inGpu = quants.filter((q) => need(q.size) <= gpu - 0.5 * GB && q.bpw >= 3.9 && q.bpw <= 8.8);
  if (inGpu.length) { choice = pick(inGpu, byBpw); verdict = 'gpu'; }
  // 2. MoE: a ~4-bit quant with the experts in RAM runs fine.
  if (!choice) {
    const q4 = quants.filter((q) => q.isMoe && q.bpw >= 3.9 && need(q.size) <= all);
    if (q4.length) { choice = pick(q4, near48); verdict = 'offload'; }
  }
  // 3. Dense: a 3-bit quant that still fits on the GPU beats a slow offload.
  if (!choice) {
    const q3 = quants.filter((q) => !q.isMoe && need(q.size) <= gpu - 0.3 * GB && q.bpw >= 3.45);
    if (q3.length) { choice = pick(q3, byBpw); verdict = 'gpu'; }
  }
  // 4. A ~4-bit file split between GPU and RAM.
  if (!choice) {
    const off = quants.filter((q) => q.bpw >= 3.9 && q.bpw <= 6 && need(q.size) <= all);
    if (off.length) { choice = pick(off, (a, b) => Math.abs(a.bpw - 4.8) - Math.abs(b.bpw - 4.8) || a.size - b.size); verdict = 'offload'; }
  }
  // 5. Whatever fits at all, smallest first.
  if (!choice) {
    const any = quants.filter((q) => need(q.size) <= all);
    if (any.length) { choice = pick(any, (a, b) => a.size - b.size); verdict = need(choice?.size ?? Infinity) <= gpu ? 'gpu' : 'offload'; }
  }
  if (!choice) {
    const smallest = [...quants].sort((a, b) => a.size - b.size)[0];
    return {
      verdict: 'too-big',
      quant: smallest.name,
      size: smallest.size,
      note: `Even the smallest file (${smallest.name}, ${fmtGB(smallest.size)}) needs about ${fmtGB(need(smallest.size))}; the box has about ${fmtGB(all)} for models.`,
      alternatives: [],
    };
  }

  const notes = [];
  const n = need(choice.size);
  if (verdict === 'gpu') {
    notes.push(`Needs about ${fmtGB(n)} of the ${fmtGB(hw.vramTotal)} on the GPU.`);
    if (choice.bpw < 3.9) notes.push('That’s a smaller, slightly less accurate file, picked because it keeps the whole model on the GPU, which is much faster than spilling into RAM.');
  } else {
    const onGpu = Math.min(1, gpu / n);
    notes.push(`Needs about ${fmtGB(n)}: ${fmtGB(Math.min(gpu, n))} on the GPU, the rest in RAM.`);
    const active = choice.active || card.activeParams;
    if (choice.isMoe) notes.push(`It’s a mixture-of-experts model${active ? ` with only ${fmtParams(active)} active per token` : ''}, so it stays usable with the experts in RAM.`);
    else if (onGpu < 0.5) notes.push(`Only ${Math.round(onGpu * 100)}% fits on the GPU, so expect it to be slow (a few words a second).`);
  }
  if (hw.diskFree != null && choice.size > hw.diskFree - 10 * GB) notes.push(`Not enough free disk: ${fmtGB(hw.diskFree)} left.`);
  if (choice.parts > 1) notes.push(`This file is split into ${choice.parts} parts, which Ollama can’t pull straight from Hugging Face.`);

  return {
    verdict,
    quant: choice.name,
    size: choice.size,
    params: choice.params || params || null,
    moe: !!choice.isMoe,
    active: choice.active || card.activeParams || null,
    split: choice.parts > 1,
    note: notes.join(' '),
    command: commandFor(card, choice),
    alternatives: quants
      .filter((q) => q !== choice && single(q))
      .sort((a, b) => a.size - b.size)
      .map((q) => ({ name: q.name, size: q.size, where: need(q.size) <= gpu ? 'gpu' : need(q.size) <= all ? 'offload' : 'too-big' })),
  };
}

function bitsFromName(q) {
  const m = String(q).toUpperCase();
  if (/F32/.test(m)) return 32;
  if (/BF16|F16/.test(m)) return 16;
  if (/Q8/.test(m)) return 8.5;
  if (/MXFP4/.test(m)) return 4.25;
  const d = m.match(/Q(\d)/);
  if (!d) return 4.5;
  const base = Number(d[1]);
  return base + (/_K_L|_K_XL/.test(m) ? 0.9 : /_K_M/.test(m) ? 0.8 : /_K_S|_XS/.test(m) ? 0.5 : /_0|_NL/.test(m) ? 0.5 : 0.3);
}

function commandFor(card, q) {
  if (card.source === 'ollama') return `ollama pull ${card.ollamaName}:${q.name}`;
  return `ollama run hf.co/${card.repo}:${q.name}`;
}

export function pullName(card, quant) {
  return card.source === 'ollama' ? `${card.ollamaName}:${quant}` : `hf.co/${card.repo}:${quant}`;
}

// ---------- "upgrade over" ----------

function family(name) {
  const base = String(name).replace(/^hf\.co\/[^/]+\//, '').replace(/-gguf$/i, '').toLowerCase();
  const m = base.match(/^([a-z]+(?:-[a-z]+)?)[-_ ]?(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return { family: m[1].replace(/-$/, ''), version: Number(m[2]) };
}

function upgradeOver(card, installedList) {
  const f = family(card.name);
  if (!f) return null;
  const older = installedList
    .map((m) => ({ m, f: family(m.name) }))
    .filter((x) => x.f && x.f.family === f.family && x.f.version < f.version)
    .map((x) => x.m.name);
  return older.length ? older : null;
}

// ---------- discovery ----------

const SKIP_ALWAYS = /(embed|rerank|reward|tts|whisper|speech|-vae|lora|adapter|mmproj|draft|eagle|-mtp\b)/i;
const SKIP_UNCENSORED = /(abliterat|uncensor|heretic|nsfw|erotic|roleplay|\brp\b|dpo-?unchained|jailbreak|lewd)/i;

async function hf(path) {
  const res = await fetch(`${cfg.hfUrl}${path}`, {
    headers: { 'User-Agent': 'Panel (self-hosted dashboard)', ...(cfg.hfToken ? { Authorization: `Bearer ${cfg.hfToken}` } : {}) },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 429) throw Object.assign(new Error('Hugging Face asked Panel to slow down (429)'), { stop: true });
  if (!res.ok) throw new Error(`Hugging Face ${res.status} for ${path.split('?')[0]}`);
  return path.includes('/raw/') || path.includes('/resolve/') ? res.text() : res.json();
}

function quantsFromSiblings(siblings) {
  const map = new Map();
  for (const s of siblings || []) {
    const f = s.rfilename || '';
    if (!/\.gguf$/i.test(f) || /mmproj/i.test(f)) continue;
    const file = f.split('/').pop();
    const m = file.match(/[-._]((?:UD-)?(?:I?Q\d[A-Z0-9_]*|BF16|F16|F32|MXFP4[A-Z0-9_]*))(?:-\d{5}-of-(\d{5}))?\.gguf$/i);
    if (!m) continue;
    const name = m[1].toUpperCase().replace(/^UD-/, 'UD-');
    const q = map.get(name) || { name, size: 0, parts: m[2] ? Number(m[2]) : 1, ud: /^UD-/.test(name), files: [] };
    q.size += s.size || s.lfs?.size || 0;
    q.files.push(f);
    map.set(name, q);
  }
  return [...map.values()];
}

const baseOf = (cardData) => {
  const b = cardData?.base_model;
  return Array.isArray(b) ? b[0] : b || null;
};

const cleanName = (repo) =>
  repo.split('/').pop().replace(/[-_.]?gguf$/i, '').replace(/^[A-Za-z0-9-]+_(?=[A-Z])/, '');

function notable(repo, info, base, opts) {
  const name = repo.split('/').pop();
  if (SKIP_ALWAYS.test(name)) return false;
  if (!opts.allowUncensored && (SKIP_UNCENSORED.test(name) || SKIP_UNCENSORED.test(base || ''))) return false;
  if (info.pipeline_tag && !/text-generation|image-text-to-text|any-to-any/.test(info.pipeline_tag)) return false;
  if (opts.includeAll) return true;
  // Re-uploads only count when they're of a model from an official org, or already popular.
  const author = repo.split('/')[0];
  const baseOrg = (base || '').split('/')[0];
  const official = (o) => cfg.modelsOfficialOrgs.some((x) => x.toLowerCase() === String(o).toLowerCase());
  if (official(author) && (!base || official(baseOrg) || baseOrg === author)) return true;
  if (base && official(baseOrg)) return true;
  return (info.downloads || 0) >= 5000 || (info.likes || 0) >= 50;
}

// Preference when several quantizers upload the same model.
const RANK = ['unsloth', 'bartowski', 'ggml-org', 'lmstudio-community'];
const rankOf = (repo) => {
  const i = RANK.indexOf(repo.split('/')[0]);
  return i < 0 ? RANK.length : i;
};

async function discoverHF(opts, budget) {
  const since = Date.now() - cfg.modelsLookbackDays * DAY;
  const expand = ['createdAt', 'lastModified', 'pipeline_tag', 'tags', 'downloads', 'likes', 'cardData'].map((e) => `expand=${e}`).join('&');
  const found = new Map(); // key -> repo info
  for (const author of cfg.modelsAuthors) {
    if (budget.calls <= 0) break;
    budget.calls--;
    let list;
    try {
      list = await hf(`/api/models?author=${encodeURIComponent(author)}&filter=gguf&sort=createdAt&direction=-1&limit=40&${expand}`);
    } catch (e) {
      if (e.stop) throw e;
      continue;
    }
    for (const m of list) {
      const created = Date.parse(m.createdAt || m.lastModified || 0);
      if (!created || created < since) continue;
      const repo = m.id || m.modelId;
      const base = baseOf(m.cardData);
      if (!notable(repo, m, base, opts)) continue;
      const key = (base ? base.split('/').pop() : cleanName(repo)).toLowerCase().replace(/[^a-z0-9.]+/g, '');
      const prev = found.get(key);
      if (!prev || rankOf(repo) < rankOf(prev.repo)) found.set(key, { repo, key, base, created, info: m });
    }
    await sleep(400);
  }
  return [...found.values()].sort((a, b) => b.created - a.created);
}

function stripCard(md) {
  return String(md || '')
    .replace(/^---[\s\S]*?\n---\s*/, '') // front matter
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```[\s\S]*?```/g, ' ') // code samples aren't facts about the model
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 9000);
}

async function buildHFCard(f) {
  const info = await hf(`/api/models/${f.repo}?blobs=true`);
  const quants = quantsFromSiblings(info.siblings);
  if (!quants.length) return null;
  const g = info.gguf || {};
  const name = f.base ? f.base.split('/').pop() : cleanName(f.repo);
  const arch = g.architecture || '';
  const active = name.match(/[-_]A(\d+(?:\.\d+)?)B\b/i);
  const tags = info.tags || [];
  // Facts come from the original model's card when it's available.
  let cardText = '';
  for (const src of [f.base, f.repo].filter(Boolean)) {
    try {
      cardText = stripCard(await hf(`/${src}/raw/main/README.md`));
      if (cardText.length > 200) break;
    } catch {}
    await sleep(300);
  }
  const license = info.cardData?.license_name || info.cardData?.license || tags.find((t) => t.startsWith('license:'))?.slice(8) || null;
  return {
    id: `hf:${f.repo}`,
    source: 'hf',
    repo: f.repo,
    name,
    base: f.base,
    url: `https://huggingface.co/${f.repo}`,
    baseUrl: f.base ? `https://huggingface.co/${f.base}` : null,
    created: new Date(f.created).toISOString(),
    lastModified: info.lastModified || null,
    params: g.total || null,
    activeParams: active ? Number(active[1]) * 1e9 : null,
    moe: /moe/i.test(arch) || !!active || /\bmoe\b|mixture-of-experts/i.test(tags.join(' ')) || /mixture[- ]of[- ]experts|\bMoE\b/.test(cardText.slice(0, 4000)),
    arch: arch || null,
    context: g.context_length || null,
    vision: info.pipeline_tag === 'image-text-to-text' || tags.includes('image-text-to-text') || (info.siblings || []).some((s) => /mmproj/i.test(s.rfilename)),
    license,
    quants: quants.map(({ files, ...q }) => q),
    cardText,
  };
}

// The Ollama library has no API, so this reads its pages. If the layout changes, this
// part fails on its own and the page says so; Hugging Face results still work.
async function lib(path) {
  const res = await fetch(`${cfg.ollamaLibraryUrl}${path}`, { headers: { 'User-Agent': 'Panel (self-hosted dashboard)' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Ollama library ${res.status}`);
  return res.text();
}

const text = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

function agoToMs(s) {
  const m = String(s).match(/(\d+|an?|yesterday)\s*(minute|hour|day|week|month|year)?/i);
  if (!m) return null;
  if (/yesterday/i.test(m[1])) return DAY;
  const n = /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
  const unit = { minute: 60_000, hour: 3_600_000, day: DAY, week: 7 * DAY, month: 30 * DAY, year: 365 * DAY }[(m[2] || 'day').toLowerCase()];
  return n * unit;
}

async function discoverOllama(opts) {
  const html = await lib('/search?o=newest');
  const items = html.split(/<li[^>]*x-test-model[^>]*>/).slice(1);
  const out = [];
  for (const it of items) {
    const href = it.match(/href="\/library\/([^"/?#]+)"/)?.[1];
    if (!href) continue;
    const updated = text(it.match(/x-test-updated[^>]*>([^<]+)</)?.[1]);
    const age = agoToMs(updated);
    if (age == null || age > cfg.modelsLookbackDays * DAY) continue;
    if (SKIP_ALWAYS.test(href)) continue;
    if (!opts.allowUncensored && SKIP_UNCENSORED.test(href)) continue;
    const caps = [...it.matchAll(/x-test-capability[^>]*>([^<]+)</g)].map((m) => text(m[1]).toLowerCase());
    if (caps.includes('embedding')) continue;
    out.push({
      name: href,
      description: text(it.match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1]),
      caps,
      sizes: [...it.matchAll(/x-test-size[^>]*>([^<]+)</g)].map((m) => text(m[1])),
      updated: new Date(Date.now() - age).toISOString(),
    });
  }
  return out;
}

async function buildOllamaCard(m) {
  const [page, tagsHtml] = await Promise.all([lib(`/library/${m.name}`), lib(`/library/${m.name}/tags`)]);
  const quants = [];
  const seen = new Set();
  const re = new RegExp(`href="/library/${m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:([^"]+)"`, 'g');
  const hits = [...tagsHtml.matchAll(re)];
  hits.forEach((h, i) => {
    const tag = h[1];
    if (seen.has(tag) || tag === 'latest') return;
    seen.add(tag);
    const chunk = tagsHtml.slice(h.index, hits[i + 1]?.index ?? h.index + 3000);
    const size = chunk.match(/(\d+(?:\.\d+)?)\s*(GB|MB)\b/);
    if (!size) return;
    const bytes = Number(size[1]) * (size[2] === 'GB' ? 1e9 : 1e6);
    const ctx = chunk.match(/(\d+)K\b\s*context/i)?.[1];
    const act = tag.match(/-a(\d+(?:\.\d+)?)b\b/i);
    quants.push({ name: tag, size: bytes, parts: 1, context: ctx ? Number(ctx) * 1024 : null, params: paramsFromTag(tag), moe: act ? true : undefined, active: act ? Number(act[1]) * 1e9 : undefined });
  });
  // When some tags are MoE (…-a4b), the others aren't.
  if (quants.some((q) => q.moe)) for (const q of quants) q.moe = !!q.moe;
  // One card per model family; params differ by tag, so keep the biggest named size as "the" model
  // and let the quant picker choose among all tags.
  const pageText = stripCard(page.match(/<div[^>]*id="readme"[\s\S]*$/)?.[0] || page);
  const active = m.name.match(/a(\d+(?:\.\d+)?)b/i) || quants.map((q) => q.name.match(/-a(\d+(?:\.\d+)?)b/i)).find(Boolean);
  return {
    id: `ollama:${m.name}`,
    source: 'ollama',
    ollamaName: m.name,
    name: m.name,
    url: `${cfg.ollamaLibraryUrl}/library/${m.name}`,
    created: m.updated,
    params: null, // differs per tag
    activeParams: active ? Number(active[1]) * 1e9 : null,
    moe: !!active || /mixture[- ]of[- ]experts|\bmoe\b/i.test(m.description + pageText.slice(0, 3000)),
    context: quants.find((q) => q.context)?.context || null,
    vision: m.caps.includes('vision'),
    license: null,
    quants,
    cardText: `${m.description}\n\n${pageText}`.slice(0, 9000),
  };
}

function paramsFromTag(tag) {
  const m = String(tag).match(/(?:^|-)(\d+(?:\.\d+)?)([bm])(?:-|$)/i);
  return m ? Number(m[1]) * (m[2].toLowerCase() === 'b' ? 1e9 : 1e6) : null;
}

// ---------- grounded summaries ----------

let summaryModelCache = { at: 0, name: null };
async function summaryModel() {
  if (cfg.summaryModel) return cfg.summaryModel;
  if (Date.now() - summaryModelCache.at < 10 * 60_000 && summaryModelCache.name) return summaryModelCache.name;
  const ps = await ollama('/api/ps').catch(() => ({}));
  let name = (ps.models || []).map((m) => m.name).find((n) => !/embed/i.test(n));
  if (!name) {
    const tags = await ollama('/api/tags').catch(() => ({}));
    // A mid-sized chat model writes better summaries than the tiniest one; prefer something that fits the GPU.
    const chat = (tags.models || []).filter((m) => !/embed/i.test(m.name) && m.size < cfg.hw.vramGB * GB * 0.9).sort((a, b) => b.size - a.size);
    name = chat[0]?.name || (tags.models || [])[0]?.name || null;
  }
  summaryModelCache = { at: Date.now(), name };
  return name;
}

// Numbers worth checking: anything with 2+ digits, a decimal, or a percent sign.
const numbersIn = (s) =>
  (String(s).match(/\d[\d,]*(?:\.\d+)?\s*%?/g) || [])
    .map((n) => n.replace(/[,\s]/g, ''))
    .filter((n) => n.length >= 2 || n.endsWith('%'));

// Words that signal a benchmark or comparison claim. If the card doesn't use them, the summary can't either.
const CLAIM_WORDS = /\b(mmlu|gsm8k|humaneval|math-?500|aime|gpqa|swe-?bench|livecodebench|arena|elo|benchmark\w*|outperform\w*|beat\w*|surpass\w*|state[- ]of[- ]the[- ]art|sota|best[- ]in[- ]class|gpt-?\d[\w.]*|claude|gemini|llama|mistral|deepseek|qwen|gemma|phi-?\d)\b/gi;

const splitSentences = (t) => String(t).match(/[^.!?]+(?:[.!?](?!\d)[^.!?]*)*?[.!?]+(?=\s|$)|[^.!?]+$/g) || [t];

// Drops any sentence with a number or a claim the model card doesn't contain.
function ground(summary, source) {
  const src = source.replace(/,/g, '').toLowerCase();
  const sentences = splitSentences(summary).map((x) => x.trim()).filter(Boolean);
  const ok = (sen) => {
    if (/(doesn[’']t|does not) (say|mention|list)/i.test(sen)) return true; // honest "not stated" lines stay
    const nums = numbersIn(sen).every((n) => src.includes(n.toLowerCase()) || src.includes(n.replace(/%$/, '').toLowerCase()));
    const claims = (sen.match(CLAIM_WORDS) || []).every((w) => src.includes(w.toLowerCase()));
    return nums && claims;
  };
  const kept = sentences.filter(ok);
  return { text: kept.join(' ').trim(), dropped: sentences.length - kept.length };
}

async function summarize(card) {
  if (!card.cardText || card.cardText.length < 80) {
    return { text: 'The model card doesn’t say much about this model yet.', grounded: true, model: null };
  }
  const model = await summaryModel();
  if (!model) throw new Error('No Ollama model to write summaries with');
  const ask = async (strict) => {
    const res = await ollama('/api/chat', {
      method: 'POST',
      timeout: 180_000,
      body: {
        model,
        stream: false,
        think: false,
        keep_alive: '5m',
        format: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] },
        options: { temperature: 0.1, num_ctx: 8192 },
        messages: [
          {
            role: 'system',
            content:
              'You summarize AI model cards for a home server owner. Use ONLY facts written in the card text you are given. ' +
              'Never add benchmark scores, comparisons, sizes or claims that are not in the text. ' +
              'If the card does not say what is new, write "The card doesn’t say what’s new." ' +
              (strict ? 'Do not include any numbers at all except ones copied exactly from the card. ' : '') +
              'Write 2 or 3 short plain-English sentences: what the model is, who made it, and what is new about it.',
          },
          { role: 'user', content: `Model: ${card.name}\n\nModel card text:\n"""\n${card.cardText}\n"""` },
        ],
      },
    });
    const raw = typeof res === 'string' ? res : res.message?.content || '';
    try { return JSON.parse(raw.replace(/<think>[\s\S]*?<\/think>/g, '')).summary || ''; } catch { return raw; }
  };
  let s = (await ask(false)).trim();
  let g = ground(s, card.cardText);
  if (g.dropped) {
    s = (await ask(true)).trim();
    g = ground(s, card.cardText);
  }
  return { text: g.text || 'Panel couldn’t write a summary it could check against the card.', grounded: true, model, droppedSentences: g.dropped };
}

// ---------- the daily check ----------

export const check = { running: false, current: null, startedAt: null, log: [] };

function prefs() {
  const s = settings.get();
  return { includeAll: !!s.modelsIncludeAll, allowUncensored: !!s.modelsAllowUncensored };
}

export function maybeCheck(force = false) {
  if (check.running) return check;
  const last = Date.parse(cache?.lastCheck || 0);
  if (!force && Date.now() - last < cfg.modelsCheckHours * 3_600_000) return check;
  if (force && Date.now() - last < 30 * 60_000) {
    const e = new Error('Checked less than 30 minutes ago. Try again a bit later.');
    e.status = 429;
    throw e;
  }
  runCheck();
  return check;
}

async function runCheck() {
  Object.assign(check, { running: true, current: 'Hugging Face', startedAt: new Date().toISOString(), log: [] });
  const opts = prefs();
  const budget = { calls: 80 };
  let added = 0;

  // Hugging Face
  try {
    const found = await discoverHF(opts, budget);
    cache.sources.hf = { ok: true, at: new Date().toISOString(), found: found.length };
    for (const f of found) {
      if (added >= cfg.modelsMaxNewPerRun || budget.calls < 3) break;
      const id = `hf:${f.repo}`;
      if (cache.seen[id] === (f.info.lastModified || f.info.createdAt) && cache.cards[id]) continue;
      check.current = f.repo;
      try {
        budget.calls -= 3;
        const card = await buildHFCard(f);
        if (card) {
          cache.cards[id] = { ...cache.cards[id], ...card };
          added++;
        }
        cache.seen[id] = f.info.lastModified || f.info.createdAt;
      } catch (e) {
        if (e.stop) throw e;
        check.log.push(`${f.repo}: ${e.message}`);
      }
      await sleep(500);
    }
  } catch (e) {
    cache.sources.hf = { ok: false, at: new Date().toISOString(), error: e.message };
  }

  // Ollama library
  check.current = 'Ollama library';
  try {
    const found = await discoverOllama(opts);
    cache.sources.ollama = { ok: found.length > 0, at: new Date().toISOString(), found: found.length, error: found.length ? null : 'Couldn’t read any models from the library page. Its layout may have changed.' };
    for (const m of found.slice(0, 10)) {
      const id = `ollama:${m.name}`;
      if (cache.seen[id] === m.updated.slice(0, 10) && cache.cards[id]) continue;
      check.current = `ollama.com/${m.name}`;
      try {
        const card = await buildOllamaCard(m);
        if (card.quants.length) cache.cards[id] = { ...cache.cards[id], ...card };
        cache.seen[id] = m.updated.slice(0, 10);
      } catch (e) {
        check.log.push(`${m.name}: ${e.message}`);
      }
      await sleep(500);
    }
  } catch (e) {
    cache.sources.ollama = { ok: false, at: new Date().toISOString(), error: e.message };
  }

  // Forget cards older than the lookback window.
  const cutoff = Date.now() - (cfg.modelsLookbackDays + 15) * DAY;
  for (const [id, c] of Object.entries(cache.cards)) if (Date.parse(c.created) < cutoff) delete cache.cards[id];

  // Summaries, one at a time (they use the GPU).
  for (const c of Object.values(cache.cards)) {
    if (cache.summaries[c.id] || cache.dismissed.includes(c.id)) continue;
    check.current = `Summarizing ${c.name}`;
    try {
      cache.summaries[c.id] = { ...(await summarize(c)), at: new Date().toISOString() };
      save();
    } catch (e) {
      check.log.push(`Summary for ${c.name}: ${e.message}`);
      break; // Ollama is probably busy or off; try again next time
    }
  }

  cache.lastCheck = new Date().toISOString();
  save();
  Object.assign(check, { running: false, current: null });
}

// ---------- pulls and deletes ----------

export const pulls = {}; // name -> { status, completed, total, done, error, startedAt }

export function pull(name) {
  if (!/^[\w./:@+-]+$/.test(name)) throw Object.assign(new Error('That doesn’t look like a model name'), { status: 400 });
  if (pulls[name] && !pulls[name].done) return pulls[name];
  const p = (pulls[name] = { name, status: 'Starting', completed: 0, total: 0, done: false, error: null, startedAt: new Date().toISOString() });
  (async () => {
    try {
      const res = await fetch(`${cfg.ollamaUrl}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: name, name, stream: true }),
      });
      if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 200)}`);
      let buf = '';
      const dec = new TextDecoder();
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          let j;
          try { j = JSON.parse(line); } catch { continue; }
          if (j.error) throw new Error(j.error);
          p.status = j.status || p.status;
          // Each layer reports its own progress; show the big one.
          if (j.total && j.total >= p.total) { p.total = j.total; p.completed = j.completed || 0; }
        }
      }
      p.status = 'Done';
      cache.shows = {}; // new model; let /api/show run again
    } catch (e) {
      p.error = e.message;
    } finally {
      p.done = true;
      p.finishedAt = new Date().toISOString();
    }
  })();
  return p;
}

export async function remove(name) {
  await ollama('/api/delete', { method: 'DELETE', body: { model: name, name } });
  delete cache.usage[name];
  save();
}

export function dismiss(id) {
  if (!cache.dismissed.includes(id)) cache.dismissed.push(id);
  save();
}

// ---------- what the page gets ----------

export async function state() {
  const [hw, inst] = await Promise.all([hardware(), installed().catch((e) => ({ error: e.message }))]);
  const installedList = Array.isArray(inst) ? inst : [];
  const installedNames = new Set(installedList.map((m) => m.name.toLowerCase()));
  const cards = Object.values(cache.cards)
    .filter((c) => !cache.dismissed.includes(c.id))
    .sort((a, b) => (b.created || '').localeCompare(a.created || ''))
    .map(({ cardText, ...c }) => {
      const f = fit(structuredClone(c), hw);
      const pullAs = f.quant ? pullName(c, f.quant) : null;
      return {
        ...c,
        quants: undefined,
        fit: f,
        pullAs,
        installed: pullAs ? installedNames.has(pullAs.toLowerCase()) : false,
        summary: cache.summaries[c.id] || null,
        upgradeOver: upgradeOver(c, installedList),
      };
    });
  return {
    hardware: hw,
    installed: inst,
    cards,
    lastCheck: cache.lastCheck || null,
    nextCheck: cache.lastCheck ? new Date(Date.parse(cache.lastCheck) + cfg.modelsCheckHours * 3_600_000).toISOString() : null,
    sources: cache.sources,
    check,
    pulls,
    prefs: prefs(),
    ollama: !!cfg.ollamaUrl,
  };
}
