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

test('inventory API requests the exact historical date and period and rejects wrong dates', async () => {
  const { default: handler } = await import('../api/qbo/report.js');
  const { sign } = await import('../lib/secrets.js');
  const F = await import('./fixtures.js');
  const seen = [];
  globalThis.fetch = async url => {
    const u = new URL(String(url));
    seen.push(u);
    const j = u.pathname.endsWith('/InventoryValuationSummary')
      ? F.inventorySummary(u.searchParams.get('report_date'))
      : F.inventoryDetail(u.searchParams.get('start_date'), u.searchParams.get('end_date'));
    return new Response(JSON.stringify(j), { status: 200 });
  };
  const invoke = async query => {
    let data;
    const res = { statusCode: 0, setHeader() {}, end(s) { data=JSON.parse(s); } };
    await handler({method:'GET', headers:{...req.headers,cookie:'gatp_session='+sign({u:'team',exp:Date.now()+3600000})}, query:{realm:REALM,name:'Real Client Inc',...query}},res);
    return {status:res.statusCode,data};
  };
  const summary = await invoke({kind:'inventory_summary',asof:'2026-03-31'});
  assert.equal(summary.status,200);
  assert.equal(summary.data.report.endDate,'2026-03-31');
  assert.equal(summary.data.report.rows[0].cells[1],'000123');
  assert.equal(seen[0].searchParams.get('report_date'),'2026-03-31');
  const detail = await invoke({kind:'inventory_detail',start:'2026-03-01',end:'2026-03-31'});
  assert.equal(detail.status,200);
  assert.equal(seen[1].searchParams.get('start_date'),'2026-03-01');
  assert.equal(seen[1].searchParams.get('end_date'),'2026-03-31');
  assert.equal((await invoke({kind:'inventory_summary',asof:'2026-02-30'})).status,400);
  globalThis.fetch=async()=>new Response(JSON.stringify(F.inventorySummary('2026-04-30')),{status:200});
  assert.equal((await invoke({kind:'inventory_summary',asof:'2026-03-31'})).data.code,'bad_report_range');
});
