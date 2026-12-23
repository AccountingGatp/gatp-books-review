// Neon Postgres storage (serverless HTTP driver).
// Vercel's Neon integration sets DATABASE_URL (and POSTGRES_URL); either works.
// Tables are created automatically on first use; db/schema.sql has the same SQL.
import { neon } from '@neondatabase/serverless';
import { HttpError } from './http.js';

let run = null;      // (text, params) => Promise<rows>
let ready = null;    // schema promise, once per instance

// Tests and the local mock server plug in another Postgres (PGlite) here.
export function setQueryRunner(fn) { run = fn; ready = null; }

function runner() {
  if (run) return run;
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) {
    throw new HttpError(500, 'Database is not configured. Connect a Neon database to the Vercel project (it sets DATABASE_URL), then redeploy.', 'config');
  }
  const sql = neon(url);
  run = (text, params) => sql.query(text, params);
  return run;
}

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS qbo_connections (
     env text NOT NULL,
     realm_id text NOT NULL,
     data jsonb NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (env, realm_id))`,
  `CREATE TABLE IF NOT EXISTS app_locks (
     key text PRIMARY KEY,
     owner text NOT NULL,
     expires_at timestamptz NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS auth_failures (
     ip text PRIMARY KEY,
     count integer NOT NULL DEFAULT 0,
     expires_at timestamptz NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS app_docs (
     path text PRIMARY KEY,
     collection text NOT NULL,
     doc_id text NOT NULL,
     data jsonb NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS app_docs_collection_idx ON app_docs (collection)`,
  // Earlier versions kept sandbox and production connections apart; move them into the shared list.
  `UPDATE qbo_connections SET env = 'qbo'
     WHERE env IN ('sandbox', 'production')
       AND realm_id NOT IN (SELECT realm_id FROM qbo_connections WHERE env = 'qbo')`,
];

async function raw(text, params = []) {
  try {
    return await runner()(text, params);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    console.error('database error', e && e.message);
    throw new HttpError(502, 'Database error: ' + ((e && e.message) || 'unknown'), 'storage');
  }
}

async function schema() {
  if (!ready) {
    ready = (async () => {
      for (const s of SCHEMA) {
        try { await runner()(s, []); }
        catch (e) {
          // Two cold starts creating the same table at once: the loser can ignore it.
          if (!/already exists|duplicate key|23505|42P07/i.test(String(e && (e.code || e.message)))) throw e;
        }
      }
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

export async function q(text, params = []) {
  try { await schema(); } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'Database setup failed: ' + ((e && e.message) || 'unknown'), 'storage');
  }
  return raw(text, params);
}

// ---------- QuickBooks connections ----------
export async function getConn(env, realm) {
  const r = await q('SELECT data FROM qbo_connections WHERE env = $1 AND realm_id = $2', [env, realm]);
  return r.length ? r[0].data : null;
}

export async function saveConn(env, realm, data) {
  await q(`INSERT INTO qbo_connections (env, realm_id, data, updated_at) VALUES ($1, $2, $3::jsonb, now())
           ON CONFLICT (env, realm_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, [env, realm, JSON.stringify(data)]);
}

export async function listConns(env) {
  const r = await q('SELECT data FROM qbo_connections WHERE env = $1', [env]);
  return r.map(x => x.data);
}

export async function deleteConn(env, realm) {
  await q('DELETE FROM qbo_connections WHERE env = $1 AND realm_id = $2', [env, realm]);
}

// ---------- short locks (token refresh) ----------
export async function acquireLock(key, owner, ms) {
  const r = await q(`INSERT INTO app_locks (key, owner, expires_at) VALUES ($1, $2, now() + $3::int * interval '1 millisecond')
                     ON CONFLICT (key) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
                     WHERE app_locks.expires_at < now()
                     RETURNING owner`, [key, owner, Math.round(ms)]);
  return r.length > 0 && r[0].owner === owner;
}

export async function releaseLock(key, owner) {
  await q('DELETE FROM app_locks WHERE key = $1 AND owner = $2', [key, owner]);
}

// ---------- sign-in rate limit ----------
export async function failCount(ip) {
  const r = await q('SELECT count FROM auth_failures WHERE ip = $1 AND expires_at > now()', [ip]);
  return r.length ? Number(r[0].count) : 0;
}

export async function recordFail(ip, windowSec) {
  await q(`INSERT INTO auth_failures (ip, count, expires_at) VALUES ($1, 1, now() + $2::int * interval '1 second')
           ON CONFLICT (ip) DO UPDATE SET
             count = CASE WHEN auth_failures.expires_at < now() THEN 1 ELSE auth_failures.count + 1 END,
             expires_at = CASE WHEN auth_failures.expires_at < now() THEN EXCLUDED.expires_at ELSE auth_failures.expires_at END`, [ip, windowSec]);
}

export async function clearFails(ip) {
  await q('DELETE FROM auth_failures WHERE ip = $1', [ip]);
}

// ---------- saved reviews (document/collection store used by the app) ----------
export async function docGet(path) {
  const r = await q('SELECT data FROM app_docs WHERE path = $1', [path]);
  return r.length ? r[0].data : null;
}

export async function docSet(path, collection, id, data) {
  await q(`INSERT INTO app_docs (path, collection, doc_id, data, updated_at) VALUES ($1, $2, $3, $4::jsonb, now())
           ON CONFLICT (path) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, [path, collection, id, JSON.stringify(data)]);
}

export async function docList(collection, max = 5000) {
  const r = await q('SELECT doc_id, data FROM app_docs WHERE collection = $1 LIMIT $2::int', [collection, max]);
  return r.map(x => ({ id: x.doc_id, data: x.data }));
}

// Only advance the latest workspace pointer if it is still the version the
// reviewer opened. Older version documents are immutable and never deleted.
export async function docCompareSet(path, collection, id, expected, data) {
  const json = JSON.stringify(data);
  const rows = expected == null
    ? await q(`INSERT INTO app_docs (path, collection, doc_id, data) VALUES ($1,$2,$3,$4::jsonb)
                 ON CONFLICT (path) DO NOTHING RETURNING path`, [path,collection,id,json])
    : await q(`UPDATE app_docs SET data=$3::jsonb, updated_at=now()
                 WHERE path=$1 AND data->>'revision'=$2 RETURNING path`, [path,expected,json]);
  return rows.length === 1;
}

export async function docCount(collection) {
  const rows = await q('SELECT count(*)::int AS count FROM app_docs WHERE collection=$1', [collection]);
  return Number(rows[0]?.count || 0);
}
