// Local end-to-end harness: serves public/ and the real api/ handlers, with fake
// Intuit (OAuth + Reports API) and an in-process Postgres (PGlite) in place of Neon.
// Run: node scripts/mock-server.js   then open http://localhost:3000 (password: test-password)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from '../test/fixtures.js';
import { PGlite } from '@electric-sql/pglite';
import { setQueryRunner } from '../lib/store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3000);
const REALM = '9341450000000001';

Object.assign(process.env, {
  QBO_CLIENT_ID: 'mock-client', QBO_CLIENT_SECRET: 'mock-secret', QBO_ENVIRONMENT: 'sandbox',
  QBO_AUTH_URL: `http://localhost:${PORT}/mock-intuit/authorize`,
  QBO_TOKEN_URL: 'http://mock-intuit/token', QBO_REVOKE_URL: 'http://mock-intuit/revoke', QBO_API_BASE: 'http://mock-intuit/api',
  APP_PASSWORD: 'test-password', SESSION_SECRET: 'x'.repeat(40),
});

// ---- local Postgres (PGlite) in place of Neon ----
const pg = new PGlite();
setQueryRunner(async (text, params) => (await pg.query(text, params)).rows);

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

// Restrict fixture columns to the requested dates for the range UI regression tests.
function financialFixture(report, q) {
  const r = structuredClone(report);
  const keep = r.Columns.Column.map((c,i) => {
    const month = c.MetaData?.find(m => m.Name === 'StartDate')?.Value?.slice(0,7);
    return i === 0 || !month || (month >= q.start_date.slice(0,7) && month <= q.end_date.slice(0,7));
  });
  r.Columns.Column = r.Columns.Column.filter((_,i) => keep[i]);
  function trim(node) {
    if (node.ColData) node.ColData = node.ColData.filter((_,i) => keep[i]);
    if (node.Header) trim(node.Header);
    if (node.Summary) trim(node.Summary);
    for (const child of node.Rows?.Row || []) trim(child);
  }
  trim(r);
  r.Header.StartPeriod = q.start_date;
  r.Header.EndPeriod = q.end_date;
  if (!keep.slice(1).some((v,i) => v && report.Columns.Column[i+1].MetaData?.some(m=>m.Name==='StartDate'))) return emptyReport(q.start_date,q.end_date);
  return r;
}

function ledgerFixture(ym, q) {
  const r = F.gl(ym);
  r.Header.StartPeriod = q.start_date;
  r.Header.EndPeriod = q.end_date;
  // Keep only transactions in the mocked request (carry forward the opening
  // balance from the last excluded line in each account).
  const visit = node => {
    const rows = node.Rows?.Row;
    if (!rows) return 0;
    let amount = 0;
    const before = rows.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x.ColData?.[0]?.value || '') && x.ColData[0].value < q.start_date);
    const beg = rows.find(x => x.ColData?.[0]?.value === 'Beginning Balance');
    if (beg && before.length) beg.ColData[8].value = before.at(-1).ColData[8].value;
    node.Rows.Row = rows.filter(x => {
      if (x.Rows) { amount += visit(x); return true; }
      const date = x.ColData?.[0]?.value || '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return true;
      if (date < q.start_date || date > q.end_date) return false;
      amount += Number(x.ColData[7].value);
      return true;
    });
    if (node.Summary?.ColData?.[7]) node.Summary.ColData[7].value = amount.toFixed(2);
    return amount;
  };
  visit(r);
  return r;
}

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
  if (p === 'preferences') return json({ Preferences: { AccountingInfoPrefs: { ClassTrackingPerTxnLine: true }, ProductAndServicesPrefs: { QuantityOnHand: true }, CurrencyPrefs: { MultiCurrencyEnabled: false }, ReportPrefs: { ReportBasis: 'Accrual' } } });
  if (p === 'reports/ProfitAndLoss') return json(financialFixture(F.pl, q));
  if (p === 'reports/BalanceSheet') return json(financialFixture(F.bs, q));
  if (p === 'reports/CashFlow') return json(emptyReport(q.start_date, q.end_date));
  if (p === 'reports/AgedReceivables') return json(F.arAging);
  if (p === 'reports/AgedPayables') return json(emptyReport(q.report_date, q.report_date));
  if (p === 'query') return json({ QueryResponse: { Account: F.accounts, startPosition: 1, maxResults: F.accounts.length } });
  if (p === 'reports/InventoryValuationSummary') return json(F.inventorySummary(q.report_date));
  if (p === 'reports/InventoryValuationDetail') return json(F.inventoryDetail(q.start_date,q.end_date));
  if (p === 'reports/GeneralLedger') {
    if (!q.columns || !q.columns.includes('klass_name')) return json({ Fault: { Error: [{ Message: 'expected class column' }] } }, 400);
    const ym = q.start_date.slice(0, 7);
    if (q.start_date === '2026-02-01' && q.end_date === '2026-02-28') { stats.tooLargeServed++; return json({ Header: {}, Columns: F.gl(ym).Columns, Rows: { Row: [{ ColData: [{ value: 'Unable to display more data. Please reduce the date range.' }] }] } }); }
    if (q.start_date === '2026-02-15') return json(emptyReport(q.start_date, q.end_date));
    if (['2026-01', '2026-02', '2026-03'].includes(ym)) return json(ledgerFixture(ym, q));
    return json(emptyReport(q.start_date, q.end_date));
  }
  return json({ Fault: { Error: [{ Message: 'mock: unknown ' + p }] } }, 400);
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const s = String(url);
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
