// Small helpers shared by the API routes. Vercel's Node runtime gives req.query,
// req.body (parsed JSON) and res.status().json(); these helpers only rely on the
// plain Node request/response API so they also work in the local test server.

export class HttpError extends Error {
  constructor(status, message, code, extra) {
    super(message);
    this.status = status;
    this.code = code || 'error';
    this.extra = extra || null;
  }
}

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export function sendError(res, err) {
  if (err instanceof HttpError) {
    return send(res, err.status, { error: err.message, code: err.code, ...(err.extra || {}) });
  }
  console.error(err);
  return send(res, 500, { error: 'Something went wrong on the server. Check the Vercel function logs.', code: 'server_error' });
}

export function query(req) {
  if (req.query && typeof req.query === 'object') return req.query;
  const u = new URL(req.url, 'http://x');
  return Object.fromEntries(u.searchParams.entries());
}

export async function body(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { throw new HttpError(400, 'Request body is not valid JSON.', 'bad_json'); } }
    if (Buffer.isBuffer(req.body)) { try { return JSON.parse(req.body.toString('utf8')); } catch { throw new HttpError(400, 'Request body is not valid JSON.', 'bad_json'); } }
    return req.body;
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 4_000_000) throw new HttpError(413, 'Request is too large.', 'too_large');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'Request body is not valid JSON.', 'bad_json'); }
}

export function cookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

export function isHttps(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto) return proto === 'https';
  return !!(req.socket && req.socket.encrypted);
}

export function origin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return `${isHttps(req) ? 'https' : 'http'}://${host}`;
}

export function appendCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  const list = prev ? (Array.isArray(prev) ? prev : [String(prev)]) : [];
  list.push(cookie);
  res.setHeader('Set-Cookie', list);
}

export function cookieString(req, name, value, maxAgeSec) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

export function method(req, allowed) {
  if (!allowed.includes(req.method)) {
    throw new HttpError(405, `Method ${req.method} is not allowed here.`, 'method');
  }
}

// Reject cross-site requests that change state. Browsers send Origin on POST/DELETE.
export function sameOrigin(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  const o = req.headers.origin;
  if (!o) return;
  let host;
  try { host = new URL(o).host; } catch { throw new HttpError(403, 'Request origin was not accepted.', 'origin'); }
  const self = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (host !== self) throw new HttpError(403, 'Request origin was not accepted.', 'origin');
}
