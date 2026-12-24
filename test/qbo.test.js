// Production company while QBO_ENVIRONMENT is still "sandbox": the sandbox server answers
// 403 ApplicationAuthorizationFailed. The app must switch to the production server, remember it,
// keep the old connection visible, and fix the company name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

Object.assign(process.env, { QBO_CLIENT_ID: 'id', QBO_CLIENT_SECRET: 'secret', QBO_ENVIRONMENT: 'sandbox', SESSION_SECRET: 'z'.repeat(40) });
delete process.env.QBO_API_BASE;

const S = await import('../lib/store.js');
const { seal } = await import('../lib/secrets.js');
const Q = await import('../lib/qbo.js');

const pg = new PGlite();
const REALM = '158358705';
await pg.exec(`CREATE TABLE qbo_connections (env text NOT NULL, realm_id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (env, realm_id))`);
await pg.query('INSERT INTO qbo_connections (env, realm_id, data) VALUES ($1,$2,$3::jsonb)', ['sandbox', REALM, JSON.stringify({
  realmId: REALM, env: 'sandbox', apiBase: 'https://sandbox-quickbooks.api.intuit.com',
  access: seal('AT'), accessExp: Date.now() + 3600e3, refresh: seal('RT'), updatedAt: Date.now(),
})]);
S.setQueryRunner(async (t, p) => (await pg.query(t, p)).rows);

const calls = [];
globalThis.fetch = async url => {
  const u = new URL(String(url));
  calls.push(u.host);
  if (u.host === 'sandbox-quickbooks.api.intuit.com') {
    return new Response(JSON.stringify({ fault: { error: [{ message: 'message=ApplicationAuthorizationFailed; errorCode=003100; statusCode=403' }], type: 'AUTHENTICATION' } }), { status: 403 });
  }
  if (u.pathname.endsWith(`/companyinfo/${REALM}`)) return new Response(JSON.stringify({ CompanyInfo: { CompanyName: 'Real Client Inc' } }), { status: 200 });
  return new Response(JSON.stringify({ QueryResponse: {} }), { status: 200 });
};
const req = { headers: { host: 'gatp-books-review1.vercel.app', 'x-forwarded-proto': 'https' } };

test('old sandbox-labelled connection is still listed', async () => {
  const r = await Q.listConnections(req);
  assert.equal(r.companies.length, 1);
  assert.equal(r.companies[0].realmId, REALM);
});

test('403 ApplicationAuthorizationFailed on sandbox switches to production and remembers it', async () => {
  const j = await Q.qboGet(req, REALM, `companyinfo/${REALM}`);
  assert.equal(j.CompanyInfo.CompanyName, 'Real Client Inc');
  assert.deepEqual(calls, ['sandbox-quickbooks.api.intuit.com', 'quickbooks.api.intuit.com']);
  calls.length = 0;
  await Q.qboGet(req, REALM, 'query', { query: 'select * from Account' });
  assert.deepEqual(calls, ['quickbooks.api.intuit.com'], 'second call goes straight to production');
  await Q.rememberName(req, REALM, 'Real Client Inc');
  const r = await Q.listConnections(req);
  assert.equal(r.companies[0].name, 'Real Client Inc');
  assert.equal(r.companies[0].live, true);
});

test('a company refused on both servers gets a clear message', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ fault: { error: [{ message: 'message=ApplicationAuthorizationFailed; errorCode=003100; statusCode=403' }] } }), { status: 403 });
  await pg.query("UPDATE qbo_connections SET data = data || '{\"apiBase\":\"https://quickbooks.api.intuit.com\"}'::jsonb");
  await assert.rejects(Q.qboGet(req, REALM, 'preferences'), e => e.status === 403 && /admin of that company/.test(e.message));
});

test('API rejects invalid or reversed calendar dates and accepts inclusive single-day requests', async () => {
  const { dates } = await import('../api/qbo/report.js');
  for (const q of [{start:'2026-02-30',end:'2026-03-01'}, {start:'2026-04-01',end:'2026-03-31'}, {start:'',end:'2026-03-31'}, {start:['2026-01-01'],end:'2026-03-31'}]) {
    assert.throws(()=>dates(q,'start','end'),e=>e.status===400&&e.code==='bad_date');
  }
  assert.doesNotThrow(()=>dates({start:'2024-02-29',end:'2024-02-29'},'start','end'));
  assert.throws(()=>dates({asof:'2026-02-29'},'asof'),e=>e.code==='bad_date');
});
