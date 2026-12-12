// Local end-to-end harness: serves public/ and the real api/ handlers, with fake
// Intuit (OAuth + Reports API) and fake Upstash Redis behind a patched fetch.
// Run: node scripts/mock-server.js   then open http://localhost:3000 (password: test-password)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from '../test/fixtures.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3000);
const REALM = '9341450000000001';

Object.assign(process.env, {
  QBO_CLIENT_ID: 'mock-client', QBO_CLIENT_SECRET: 'mock-secret', QBO_ENVIRONMENT: 'sandbox',
  QBO_AUTH_URL: `http://localhost:${PORT}/mock-intuit/authorize`,
  QBO_TOKEN_URL: 'http://mock-intuit/token', QBO_REVOKE_URL: 'http://mock-intuit/revoke', QBO_API_BASE: 'http://mock-intuit/api',
  APP_PASSWORD: 'test-password', SESSION_SECRET: 'x'.repeat(40),
  KV_REST_API_URL: 'http://mock-redis', KV_REST_API_TOKEN: 'mock',
});

// ---- fake Redis ----
const kv = new Map(), sets = new Map(), ttl = new Map();
const alive = k => { const t = ttl.get(k); if (t && Date.now() > t) { kv.delete(k); ttl.delete(k); return false; } return kv.has(k); };
function redisCmd([c, ...a]) {
  c = c.toUpperCase();
  if (c === 'GET') return alive(a[0]) ? kv.get(a[0]) : null;
  if (c === 'SET') {
    const nx = a.includes('NX'), pxI = a.indexOf('PX');
    if (nx && alive(a[0])) return null;
    kv.set(a[0], a[1]); if (pxI > 0) ttl.set(a[0], Date.now() + Number(a[pxI + 1])); else ttl.delete(a[0]);
    return 'OK';
  }
  if (c === 'DEL') { let n = 0; for (const k of a) { n += kv.delete(k) || sets.delete(k) ? 1 : 0; } return n; }
  if (c === 'MGET') return a.map(k => (alive(k) ? kv.get(k) : null));
  if (c === 'INCR') { const v = (Number(alive(a[0]) ? kv.get(a[0]) : 0) || 0) + 1; kv.set(a[0], String(v)); return v; }
  if (c === 'EXPIRE') { ttl.set(a[0], Date.now() + Number(a[1]) * 1000); return 1; }
  if (c === 'SADD') { const s = sets.get(a[0]) || new Set(); a.slice(1).forEach(x => s.add(x)); sets.set(a[0], s); return 1; }
  if (c === 'SREM') { const s = sets.get(a[0]); if (s) a.slice(1).forEach(x => s.delete(x)); return 1; }
  if (c === 'SMEMBERS') return [...(sets.get(a[0]) || [])];
  throw new Error('mock redis: unsupported ' + c);
}

// ---- fake Intuit ----
let tokenSeq = 0, currentRefresh = null;
const issued = new Map();
const stats = { refreshes: 0, apiCalls: 0, tooLargeServed: 0, rejectedRefresh: 0 };
function issue() {
  tokenSeq++;
  const at = 'at-' + tokenSeq, rt = 'rt-' + tokenSeq;
  issued.set(at, Date.now() + 100_000);
  currentRefresh = rt;
  return { access_token: at, refresh_token: rt, token_type: 'bearer', expires_in: 100, x_refresh_token_expires_in: 8640000, x_refresh_token_hard_expires_in: 157680000 };
}
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', intuit_tid: 'mock-tid' } });
const emptyReport = (start, end) => ({ Header: { StartPeriod: start, EndPeriod: end, Option: [{ Name: 'NoReportData', Value: 'true' }] }, Columns: F.gl('2026-01').Columns, Rows: {} });

function intuit(url, init) {
  const u = new URL(url);
  if (u.pathname === '/token') {
    const form = new URLSearchParams(init.body);
    if (form.get('grant_type') === 'authorization_code') return json(issue());
    if (form.get('refresh_token') !== currentRefresh) { stats.rejectedRefresh++; return json({ error: 'invalid_grant' }, 400); }
    stats.refreshes++; return json(issue());
  }
  if (u.pathname === '/revoke') return new Response('', { status: 200 });
  const auth = (init.headers && (init.headers.Authorization || init.headers.authorization)) || '';
  const exp = issued.get(auth.replace('Bearer ', ''));
  if (!exp || Date.now() > exp) return json({ fault: { error: [{ message: 'AuthenticationFailed' }] } }, 401);
  stats.apiCalls++;
  const p = u.pathname.replace(`/api/v3/company/${REALM}/`, '');
  const q = Object.fromEntries(u.searchParams);
  if (p.startsWith('companyinfo/')) return json({ CompanyInfo: { CompanyName: 'Lakeside Design LLC', Country: 'US', FiscalYearStartMonth: 'January' } });
  if (p === 'preferences') return json({ Preferences: { AccountingInfoPrefs: { ClassTrackingPerTxnLine: true }, CurrencyPrefs: { MultiCurrencyEnabled: false }, ReportPrefs: { ReportBasis: 'Accrual' } } });
  if (p === 'reports/ProfitAndLoss') return json(F.pl);
  if (p === 'reports/BalanceSheet') return json(F.bs);
  if (p === 'reports/CashFlow') return json(emptyReport(q.start_date, q.end_date));
  if (p === 'reports/AgedReceivables') return json(F.arAging);
  if (p === 'reports/AgedPayables') return json(emptyReport(q.report_date, q.report_date));
  if (p === 'query') return json({ QueryResponse: { Account: F.accounts, startPosition: 1, maxResults: F.accounts.length } });
  if (p === 'reports/GeneralLedger') {
    if (!q.columns || !q.columns.includes('klass_name')) return json({ Fault: { Error: [{ Message: 'expected class column' }] } }, 400);
    const ym = q.start_date.slice(0, 7);
    if (q.start_date === '2026-02-01' && q.end_date === '2026-02-28') { stats.tooLargeServed++; return json({ Header: {}, Columns: F.gl(ym).Columns, Rows: { Row: [{ ColData: [{ value: 'Unable to display more data. Please reduce the date range.' }] }] } }); }
    if (q.start_date === '2026-02-15') return json(emptyReport(q.start_date, q.end_date));
    if (['2026-01', '2026-02', '2026-03'].includes(ym)) return json(F.gl(ym));
    return json(emptyReport(q.start_date, q.end_date));
  }
  return json({ Fault: { Error: [{ Message: 'mock: unknown ' + p }] } }, 400);
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const s = String(url);
  if (s.startsWith('http://mock-redis')) {
    const body = JSON.parse(init.body);
    if (s.endsWith('/pipeline')) return json(body.map(c => ({ result: redisCmd(c) })));
    return json({ result: redisCmd(body) });
  }
  if (s.startsWith('http://mock-intuit')) return intuit(s, init);
  return realFetch(url, init);
};

// ---- router ----
const routes = {
  '/api/auth': '../api/auth.js', '/api/db': '../api/db.js',
  '/api/qbo/connect': '../api/qbo/connect.js', '/api/qbo/callback': '../api/qbo/callback.js',
  '/api/qbo/companies': '../api/qbo/companies.js', '/api/qbo/report': '../api/qbo/report.js',
};
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript' };

http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${PORT}`);
  if (u.pathname === '/mock-intuit/authorize') {
    const to = new URL(u.searchParams.get('redirect_uri'));
    to.searchParams.set('code', 'mock-code'); to.searchParams.set('state', u.searchParams.get('state')); to.searchParams.set('realmId', REALM);
    res.writeHead(302, { Location: to.toString() }); return res.end();
  }
  if (u.pathname === '/__stats') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(stats)); }
  if (routes[u.pathname]) {
    req.query = Object.fromEntries(u.searchParams);
    const mod = await import(routes[u.pathname]);
    return mod.default(req, res);
  }
  const f = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname);
  if (!f.startsWith(path.join(root, 'public')) || !fs.existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(`mock server on http://localhost:${PORT}`));
