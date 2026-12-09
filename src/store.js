// Tiny JSON file store in DATA_DIR. Writes are debounced and atomic.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cfg } from './config.js';

const files = new Map();

export async function load(name, fallback) {
  try {
    const data = JSON.parse(await readFile(join(cfg.dataDir, `${name}.json`), 'utf8'));
    files.set(name, { data, timer: null });
    return data;
  } catch {
    files.set(name, { data: fallback, timer: null });
    return fallback;
  }
}

export function get(name) {
  return files.get(name)?.data;
}

export function save(name, data, delay = 2000) {
  const f = files.get(name) || { data, timer: null };
  f.data = data;
  files.set(name, f);
  clearTimeout(f.timer);
  f.timer = setTimeout(() => flush(name), delay);
}

export async function flush(name) {
  const f = files.get(name);
  if (!f) return;
  clearTimeout(f.timer);
  try {
    await mkdir(cfg.dataDir, { recursive: true });
    const path = join(cfg.dataDir, `${name}.json`);
    await writeFile(`${path}.tmp`, JSON.stringify(f.data));
    await rename(`${path}.tmp`, path);
  } catch (e) {
    console.error(`[panel] could not save ${name}: ${e.message}`);
  }
}

export async function flushAll() {
  await Promise.all([...files.keys()].map(flush));
}
