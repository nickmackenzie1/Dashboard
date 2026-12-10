// Panel's own settings, kept in DATA_DIR/settings.json.
import * as store from './store.js';

const DEFAULTS = {
  order: [], // app keys in display order
  pinned: [],
  groups: {}, // key -> group name
  groupOrder: [],
  familyHidden: [],
  meta: {}, // key -> { icon, description, link }
  detailsDone: [], // keys already reviewed in "Fill in details"
};

let settings = { ...DEFAULTS };

export async function init() {
  settings = { ...DEFAULTS, ...(await store.load('settings', {})) };
}

export const get = () => settings;

const keyList = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string'))].slice(0, 2000) : undefined);
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const url = (v) => {
  const s = str(v, 500);
  return /^https?:\/\//i.test(s) ? s : '';
};

export function update(patch) {
  const s = { ...settings };
  for (const k of ['order', 'groupOrder', 'pinned', 'familyHidden', 'detailsDone']) {
    if (patch[k]) s[k] = keyList(patch[k]);
  }
  if (patch.group && typeof patch.group.key === 'string') {
    s.groups = { ...s.groups };
    const name = str(patch.group.name, 40);
    if (name) s.groups[patch.group.key] = name;
    else delete s.groups[patch.group.key];
  }
  if (patch.meta && typeof patch.meta.key === 'string') {
    s.meta = { ...s.meta };
    const m = { title: str(patch.meta.title, 40), icon: url(patch.meta.icon), description: str(patch.meta.description, 80), link: url(patch.meta.link) };
    if (m.title || m.icon || m.description || m.link) s.meta[patch.meta.key] = m;
    else delete s.meta[patch.meta.key];
  }
  for (const k of ['modelsIncludeAll', 'modelsAllowUncensored']) {
    if (typeof patch[k] === 'boolean') s[k] = patch[k];
  }
  // Batch apply from "Fill in details"
  if (Array.isArray(patch.details)) {
    s.meta = { ...s.meta };
    s.groups = { ...s.groups };
    const hidden = new Set(s.familyHidden);
    const done = new Set(s.detailsDone);
    for (const d of patch.details.slice(0, 500)) {
      if (typeof d?.key !== 'string') continue;
      const prev = s.meta[d.key] || {};
      const m = {
        title: d.title === undefined ? prev.title || '' : str(d.title, 40),
        icon: d.icon === undefined ? prev.icon || '' : url(d.icon),
        description: d.description === undefined ? prev.description || '' : str(d.description, 80),
        link: d.link === undefined ? prev.link || '' : url(d.link),
      };
      if (m.title || m.icon || m.description || m.link) s.meta[d.key] = m;
      if (typeof d.group === 'string' && d.group.trim()) s.groups[d.key] = str(d.group, 40);
      if (d.family === true) hidden.delete(d.key);
      if (d.family === false) hidden.add(d.key);
      done.add(d.key);
    }
    s.familyHidden = [...hidden];
    s.detailsDone = [...done];
  }
  settings = s;
  store.save('settings', settings, 200);
  return settings;
}
