// POST /api/db — storage for saved reviews, used by the app when it is not running inside claude.ai.
// Implements the small document/collection API the app already uses:
//   {op:'get', path:'clients/acme'}                  -> {exists, data, id}
//   {op:'set', path:'clients/acme', data:{...}}      -> {ok}
//   {op:'add', path:'clients/acme/reviews', data}    -> {id}
//   {op:'list', path:'clients', orderBy, dir, limit} -> {docs:[{id,data}]}
import { send, sendError, body, HttpError, method } from '../lib/http.js';
import { requireSession } from '../lib/session.js';
import { redis, pipeline } from '../lib/store.js';
import { randomId } from '../lib/secrets.js';

const SEG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;

function parsePath(p, want) {
  const segs = String(p || '').split('/');
  if (!segs.length || segs.length > 8 || !segs.every(s => SEG.test(s))) throw new HttpError(400, 'Invalid storage path.', 'bad_path');
  const isDoc = segs.length % 2 === 0;
  if (want === 'doc' && !isDoc) throw new HttpError(400, 'Path must point to a document.', 'bad_path');
  if (want === 'col' && isDoc) throw new HttpError(400, 'Path must point to a collection.', 'bad_path');
  return segs;
}

const docKey = segs => 'db:doc:' + segs.join('/');
const colKey = segs => 'db:col:' + segs.join('/');

export default async function handler(req, res) {
  try {
    method(req, ['POST']);
    requireSession(req);
    const b = await body(req);
    const op = b.op;

    if (op === 'get') {
      const s = parsePath(b.path, 'doc');
      const v = await redis('GET', docKey(s));
      return send(res, 200, { exists: v != null, id: s[s.length - 1], data: v != null ? JSON.parse(v) : null });
    }

    if (op === 'set' || op === 'add') {
      if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) throw new HttpError(400, 'Data must be an object.', 'bad_data');
      let s;
      if (op === 'set') s = parsePath(b.path, 'doc');
      else { const c = parsePath(b.path, 'col'); s = [...c, Date.now().toString(36) + randomId(6).replace(/[^A-Za-z0-9]/g, 'x')]; }
      const json = JSON.stringify(b.data);
      if (json.length > 900_000) throw new HttpError(413, 'This saved item is too large to store.', 'quota_exceeded');
      await pipeline([
        ['SET', docKey(s), json],
        ['SADD', colKey(s.slice(0, -1)), s[s.length - 1]],
      ]);
      return send(res, 200, { ok: true, id: s[s.length - 1] });
    }

    if (op === 'list') {
      const c = parsePath(b.path, 'col');
      const ids = (await redis('SMEMBERS', colKey(c))) || [];
      if (!ids.length) return send(res, 200, { docs: [] });
      const vals = await redis('MGET', ...ids.map(id => docKey([...c, id])));
      let docs = ids.map((id, i) => ({ id, data: vals[i] != null ? JSON.parse(vals[i]) : null })).filter(d => d.data);
      if (b.orderBy) {
        const f = String(b.orderBy), dir = b.dir === 'desc' ? -1 : 1;
        docs.sort((x, y) => { const a = x.data[f], z = y.data[f]; return (a > z ? 1 : a < z ? -1 : 0) * dir; });
      }
      const lim = Math.min(Math.max(Number(b.limit) || 500, 1), 1000);
      return send(res, 200, { docs: docs.slice(0, lim) });
    }

    throw new HttpError(400, 'Unknown operation.', 'bad_op');
  } catch (e) {
    return sendError(res, e);
  }
}
