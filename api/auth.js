// GET  /api/auth            -> { app, authed, qboEnv }
// POST /api/auth {action:'login', password} | {action:'logout'}
import { send, sendError, body, HttpError, sameOrigin } from '../lib/http.js';
import { readSession, startSession, endSession } from '../lib/session.js';
import { safeEqual } from '../lib/secrets.js';
import { redis } from '../lib/store.js';

const env = () => (String(process.env.QBO_ENVIRONMENT || 'sandbox').toLowerCase() === 'production' ? 'production' : 'sandbox');

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      let authed = false;
      try { authed = !!readSession(req); } catch { authed = false; }
      return send(res, 200, { app: 'gatp-books-review', authed, qboEnv: env() });
    }
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.', 'method');
    sameOrigin(req);
    const b = await body(req);
    if (b.action === 'logout') { endSession(req, res); return send(res, 200, { ok: true }); }
    if (b.action !== 'login') throw new HttpError(400, 'Unknown action.', 'bad_action');

    const pw = process.env.APP_PASSWORD;
    if (!pw) throw new HttpError(500, 'APP_PASSWORD is not set in the Vercel environment variables.', 'config');

    // Slow down guessing: 10 attempts per IP per 15 minutes.
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const rk = `auth:fail:${ip}`;
    const fails = Number(await redis('GET', rk)) || 0;
    if (fails >= 10) throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.', 'rate');

    if (typeof b.password !== 'string' || !safeEqual(b.password, pw)) {
      await redis('INCR', rk);
      await redis('EXPIRE', rk, 900);
      throw new HttpError(401, 'Wrong password.', 'bad_password');
    }
    await redis('DEL', rk);
    startSession(req, res);
    return send(res, 200, { ok: true });
  } catch (e) {
    return sendError(res, e);
  }
}
