// POST /api/db — storage for saved reviews, used by the app when it is not running inside claude.ai.
// Implements the small document/collection API the app already uses:
//   {op:'get', path:'clients/acme'}                  -> {exists, data, id}
//   {op:'set', path:'clients/acme', data:{...}}      -> {ok}
//   {op:'add', path:'clients/acme/reviews', data}    -> {id}
//   {op:'list', path:'clients', orderBy, dir, limit} -> {docs:[{id,data}]}
import { send, sendError, body, HttpError, method } from '../lib/http.js';
import { requireSession } from '../lib/session.js';
import { docGet, docSet, docList, docCompareSet, docCount } from '../lib/store.js';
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


export default async function handler(req, res) {
  try {
    method(req, ['POST']);
    requireSession(req);
    const b = await body(req);
    const op = b.op;

    if (op === 'get') {
      const s = parsePath(b.path, 'doc');
      const v = await docGet(s.join('/'));
      return send(res, 200, { exists: v != null, id: s[s.length - 1], data: v });
    }

    if (op === 'workspace_commit') {
      const s = parsePath(b.path, 'doc');
      if (s.length !== 4 || s[0] !== 'review-workspaces' || s[2] !== 'periods' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(s[3]) || !b.data ||
          !SEG.test(String(b.data.revision || '')) ||
          (b.expected !== null && !SEG.test(String(b.expected || ''))) ||
          JSON.stringify(b.data).length > 900_000) {
        throw new HttpError(400, 'Invalid workspace commit.', 'bad_data');
      }
      const manifest = await docGet(s.join('/') + '/versions/' + b.data.revision);
      if (!manifest || manifest.revision !== b.data.revision || manifest.scope !== s[1] ||
          manifest.period !== s[3] || manifest.chunks !== b.data.chunks ||
          !Number.isInteger(manifest.chunks) || manifest.chunks < 1 || manifest.chunks > 500 ||
          await docCount(s.join('/') + '/versions/' + b.data.revision + '/chunks') !== manifest.chunks) {
        throw new HttpError(400, 'Workspace version is incomplete.', 'bad_data');
      }
      const ok = await docCompareSet(s.join('/'), s.slice(0,-1).join('/'), s[3], b.expected, manifest);
      if (!ok) throw new HttpError(409, 'Another reviewer saved this period. Your current working is still here; download it or reopen the latest saved review before continuing.', 'workspace_conflict');
      return send(res, 200, {ok:true});
    }

    if (op === 'set' || op === 'add') {
      if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) throw new HttpError(400, 'Data must be an object.', 'bad_data');
      let s;
      if (op === 'set') s = parsePath(b.path, 'doc');
      else { const c = parsePath(b.path, 'col'); s = [...c, Date.now().toString(36) + randomId(6).replace(/[^A-Za-z0-9]/g, 'x')]; }
      const json = JSON.stringify(b.data);
      if (json.length > 900_000) throw new HttpError(413, 'This saved item is too large to store.', 'quota_exceeded');
      await docSet(s.join('/'), s.slice(0, -1).join('/'), s[s.length - 1], b.data);
      return send(res, 200, { ok: true, id: s[s.length - 1] });
    }

    if (op === 'list') {
      const c = parsePath(b.path, 'col');
      let docs = (await docList(c.join('/'))).filter(d => d.data);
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
