// Upstash Redis over its REST API (no SDK needed).
// Vercel's Upstash integration sets KV_REST_API_URL / KV_REST_API_TOKEN;
// a database created directly at upstash.com gives UPSTASH_REDIS_REST_URL / _TOKEN.
import { HttpError } from './http.js';

function conf() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new HttpError(500, 'Storage is not configured. Add an Upstash Redis database to the Vercel project (it sets KV_REST_API_URL and KV_REST_API_TOKEN), then redeploy.', 'config');
  }
  return { url: url.replace(/\/+$/, ''), token };
}

async function call(path, payload) {
  const { url, token } = conf();
  let r;
  try {
    r = await fetch(url + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    throw new HttpError(502, 'Storage could not be reached: ' + (e && e.message || 'network error'), 'storage');
  }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new HttpError(502, 'Storage error: ' + ((j && j.error) || r.status), 'storage');
  return j;
}

export async function redis(...args) {
  const j = await call('', args.map(String));
  if (j.error) throw new HttpError(502, 'Storage error: ' + j.error, 'storage');
  return j.result;
}

export async function pipeline(cmds) {
  if (!cmds.length) return [];
  const j = await call('/pipeline', cmds.map(c => c.map(String)));
  return j.map(x => {
    if (x.error) throw new HttpError(502, 'Storage error: ' + x.error, 'storage');
    return x.result;
  });
}

export async function getJSON(key) {
  const v = await redis('GET', key);
  if (v == null) return null;
  try { return JSON.parse(v); } catch { return null; }
}

export async function setJSON(key, value) {
  return redis('SET', key, JSON.stringify(value));
}
