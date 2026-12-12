// Signing (sessions, OAuth state) and encryption at rest (QuickBooks tokens).
import crypto from 'node:crypto';
import { HttpError } from './http.js';

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) {
    throw new HttpError(500, 'SESSION_SECRET is missing or shorter than 32 characters. Set it in the Vercel project environment variables, then redeploy.', 'config');
  }
  return s;
}

const key = label => crypto.createHash('sha256').update(secret() + '|' + label).digest();

export function sign(obj) {
  const p = Buffer.from(JSON.stringify(obj)).toString('base64url');
  const m = crypto.createHmac('sha256', key('sign')).update(p).digest('base64url');
  return p + '.' + m;
}

export function verify(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [p, m] = token.split('.');
  const want = crypto.createHmac('sha256', key('sign')).update(p).digest();
  let got;
  try { got = Buffer.from(m, 'base64url'); } catch { return null; }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  try {
    const o = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    if (o.exp && Date.now() > o.exp) return null;
    return o;
  } catch { return null; }
}

// AES-256-GCM. Key comes from TOKEN_ENCRYPTION_KEY if set, otherwise from SESSION_SECRET.
function encKey() {
  const k = process.env.TOKEN_ENCRYPTION_KEY;
  return k ? crypto.createHash('sha256').update(k).digest() : key('tokens');
}

export function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
}

export function open(sealed) {
  const [v, iv, tag, enc] = String(sealed || '').split('.');
  if (v !== 'v1') throw new Error('Unknown token format');
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
}

export function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

export const randomId = (n = 16) => crypto.randomBytes(n).toString('base64url');
