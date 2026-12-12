// GET  /api/qbo/companies                       -> connected companies
// POST /api/qbo/companies {action:'disconnect', realmId}
import { send, sendError, body, HttpError } from '../../lib/http.js';
import { requireSession } from '../../lib/session.js';
import { listConnections, disconnect } from '../../lib/qbo.js';

export default async function handler(req, res) {
  try {
    requireSession(req);
    if (req.method === 'GET') return send(res, 200, await listConnections(req));
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.', 'method');
    const b = await body(req);
    if (b.action !== 'disconnect') throw new HttpError(400, 'Unknown action.', 'bad_action');
    if (!/^\d{1,30}$/.test(String(b.realmId || ''))) throw new HttpError(400, 'Invalid company id.', 'bad_realm');
    await disconnect(req, String(b.realmId));
    return send(res, 200, { ok: true });
  } catch (e) {
    return sendError(res, e);
  }
}
