// GET /api/qbo/connect -> redirects to Intuit to authorize one QuickBooks company.
import { sendError, appendCookie, cookieString } from '../../lib/http.js';
import { requireSession } from '../../lib/session.js';
import { sign, randomId } from '../../lib/secrets.js';
import { authorizeUrl } from '../../lib/qbo.js';

export default async function handler(req, res) {
  try {
    requireSession(req);
    const nonce = randomId(16);
    const state = sign({ n: nonce, exp: Date.now() + 15 * 60 * 1000 });
    appendCookie(res, cookieString(req, 'qbo_state', nonce, 15 * 60));
    res.statusCode = 302;
    res.setHeader('Location', authorizeUrl(req, state));
    res.setHeader('Cache-Control', 'no-store');
    res.end();
  } catch (e) {
    if (e && e.code === 'auth') {
      res.statusCode = 302;
      res.setHeader('Location', '/');
      return res.end();
    }
    return sendError(res, e);
  }
}
