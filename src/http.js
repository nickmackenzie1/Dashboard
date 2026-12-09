// Small HTTP(S) client for talking to apps on the LAN. Unlike fetch, it accepts
// self-signed certificates (mkcert and friends), since these are your own apps.
import http from 'node:http';
import https from 'node:https';

const insecure = new https.Agent({ rejectUnauthorized: false, keepAlive: false });

export function get(url, { timeout = 5000, maxBytes = 200_000, redirects = 3, body = true } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { agent: u.protocol === 'https:' ? insecure : undefined, timeout, headers: { 'User-Agent': 'Panel', Accept: 'text/html,*/*' } }, (res) => {
      const status = res.statusCode || 0;
      const loc = res.headers.location;
      if (redirects > 0 && status >= 300 && status < 400 && loc) {
        res.resume();
        return resolve(get(new URL(loc, u).toString(), { timeout, maxBytes, redirects: redirects - 1, body }));
      }
      if (!body) {
        res.resume();
        return resolve({ status, headers: res.headers, url: u.toString(), text: '' });
      }
      let size = 0;
      const chunks = [];
      res.on('data', (c) => {
        size += c.length;
        if (size <= maxBytes) chunks.push(c);
        else res.destroy();
      });
      const done = () => resolve({ status, headers: res.headers, url: u.toString(), text: Buffer.concat(chunks).toString('utf8') });
      res.on('end', done);
      res.on('close', done);
      res.on('error', done);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('Timed out'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
  });
}

// Try the URL; if plain http fails outright, the port may only speak https.
export async function reach(url, opts) {
  try {
    return await get(url, opts);
  } catch (e) {
    if (!url.startsWith('http:')) throw e;
    const alt = `https:${url.slice(5)}`;
    try {
      const r = await get(alt, opts);
      return { ...r, upgraded: true };
    } catch {
      throw e;
    }
  }
}
