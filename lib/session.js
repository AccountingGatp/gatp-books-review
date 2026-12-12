// Team login: one shared password (APP_PASSWORD) gives a signed, HttpOnly session cookie.
import { cookies, cookieString, appendCookie, HttpError, sameOrigin } from './http.js';
import { sign, verify } from './secrets.js';

const NAME = 'gatp_session';
const DAYS = Number(process.env.SESSION_DAYS || 7);

export function readSession(req) {
  return verify(cookies(req)[NAME]);
}

export function startSession(req, res) {
  const exp = Date.now() + DAYS * 864e5;
  appendCookie(res, cookieString(req, NAME, sign({ u: 'team', exp }), DAYS * 86400));
}

export function endSession(req, res) {
  appendCookie(res, cookieString(req, NAME, '', 0));
}

// Throws 401 unless the request carries a valid session; also blocks cross-site writes.
export function requireSession(req) {
  sameOrigin(req);
  if (!readSession(req)) throw new HttpError(401, 'Please sign in.', 'auth');
}
