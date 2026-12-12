import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine as E, plain } from './engine.js';
import * as F from './fixtures.js';
import { financialGrid, agingGrid, glGrid, accountListGrid, glColumns } from '../lib/convert.js';

const CO = 'Lakeside Design LLC';

test('Profit and Loss converts and parses with month columns and sections', () => {
  const { grid } = financialGrid(F.pl, 'pl', CO);
  const R = E.parseReport(grid, 'pl');
  assert.equal(R.company, CO);
  assert.equal(R.basis, 'accrual');
  assert.deepEqual(plain(R.cols.map(c => c.key)), ['2026-01', '2026-02', '2026-03']);
  const elec = R.rows.find(r => r.name === 'Electric');
  assert.deepEqual(plain(elec.path), ['Expenses', 'Utilities']);
  assert.deepEqual(plain(elec.vals), [380, 410, 2900]);
  const ni = R.rows.find(r => r.name === 'Net Income');
  assert.ok(ni.computed);
  const tu = R.rows.find(r => r.name === 'Total Utilities');
  assert.ok(tu.total);
  // After "Total Utilities", Wages is back directly under Expenses.
  assert.deepEqual(plain(R.rows.find(r => r.name === 'Wages').path), ['Expenses']);
  assert.deepEqual(plain(R.rows.find(r => r.name === 'Interest Income').path), ['Other Income']);
});

test('Balance Sheet converts; sections map to the app\'s bank/AR/AP groups and it ties', () => {
  const { grid } = financialGrid(F.bs, 'bs', CO);
  const B = E.parseReport(grid, 'bs');
  const sec = n => E.bsSection(B.rows.find(r => r.name === n));
  assert.equal(sec('Checking'), 'bank');
  assert.equal(sec('Accounts Receivable (A/R)'), 'ar');
  assert.equal(sec('Undeposited Funds'), 'oca');
  assert.equal(sec('Equipment'), 'fa');
  assert.equal(sec('Accounts Payable (A/P)'), 'ap');
  assert.equal(sec('Amex'), 'cc');
  assert.equal(E.bsGroup(B.rows.find(r => r.name === 'Retained Earnings')), 'equity');
  const P = E.parseReport(financialGrid(F.pl, 'pl', CO).grid, 'pl');
  const found = E.runFinancials({ pl: P, bs: B }, {});
  const checks = new Set(found.map(f => f.check));
  assert.ok(!checks.has('bs_tie'), 'balance sheet should balance');
  assert.ok(!checks.has('bs_ni'), 'net income should tie to the P&L');
  assert.ok(!checks.has('basis'));
  assert.ok(checks.has('flux_pl'), 'electric jump should be flagged');
});

test('A/R aging keeps customers and the grand total only, and ties to the balance sheet', () => {
  const { grid } = agingGrid(F.arAging, 'ar_aging', CO, '2026-03-31');
  const A = E.parseAging(grid, 'ar_aging');
  assert.equal(E.fmtD(A.asOf), '03/31/2026');
  assert.deepEqual(plain(A.rows.map(r => r.name)), ['Acme Corp', 'Bright Dental:Downtown', 'Bright Dental:Uptown', 'Zen Studio']);
  assert.equal(A.total.total, 52000);
  assert.equal(A.buckets.length, 5);
  const B = E.parseReport(financialGrid(F.bs, 'bs', CO).grid, 'bs');
  const found = E.runAging(A, null, {}, { bs: B });
  assert.ok(!found.some(f => f.check === 'aging_tie'));
  assert.ok(found.some(f => f.check === 'ar_old' || f.check === 'aging_share'));
});

test('General ledger months convert, merge and feed the checks', () => {
  const parts = ['2026-01', '2026-02', '2026-03'].map(ym => E.parseGrid(glGrid(F.gl(ym), CO).grid));
  assert.equal(parts[0].format, 'sectioned');
  assert.equal(parts[0].meta.title[0], CO);
  assert.ok(parts[0].hasClass);
  const G = E.mergeGL(parts);
  assert.equal(G.txns.length, 18);
  const accts = new Set(G.txns.map(t => t.account));
  assert.deepEqual([...accts].sort(), ['Checking', 'Electric', 'Rent Expense', 'Uncategorized Expense']);
  const rent = G.txns.find(t => t.account === 'Rent Expense');
  assert.equal(rent.cls, 'Admin');
  assert.equal(rent.split, 'Checking');
  assert.equal(rent.name, 'Lakeview Properties');
  assert.equal(G.accts.find(a => a.name === 'Checking').beg.bal, 10000);
  const coa = E.parseAccountList(accountListGrid(F.accounts, CO).grid);
  const M = E.buildModel(G, { hints: E.typeHints({ coa }) });
  const found = E.runChecks(M, {}, null);
  assert.ok(found.some(f => f.check === 'uncat'), 'uncategorized lines should be found');
});

test('Account list carries exact QuickBooks types', () => {
  const C = E.parseAccountList(accountListGrid(F.accounts, CO).grid);
  const t = n => { const r = C.rows.find(x => x.full === n); return E.typeFromList(r.type, r.detail, r.name); };
  assert.equal(t('Checking'), 'bank');
  assert.equal(t('Undeposited Funds'), 'ufunds');
  assert.equal(t('Accounts Receivable (A/R)'), 'ar');
  assert.equal(t('Accumulated Depreciation'), 'contra');
  assert.equal(t('Utilities:Electric'), 'expense');
  assert.equal(t('Interest Income'), 'oincome');
  assert.equal(t('Amex'), 'cc');
  assert.equal(C.rows.find(x => x.full === 'Utilities:Electric').name, 'Electric');
});

test('GL column list follows class tracking and multicurrency', () => {
  assert.ok(glColumns({ classTracking: true }).includes('klass_name'));
  assert.ok(!glColumns({ classTracking: false }).includes('klass_name'));
  assert.ok(glColumns({ multiCurrency: true }).includes('subt_nat_home_amount'));
});

test('Empty GL month is reported as empty, not as an error', () => {
  const r = { Header: { StartPeriod: '2026-04-01', EndPeriod: '2026-04-30', Option: [{ Name: 'NoReportData', Value: 'true' }] }, Columns: F.gl('2026-01').Columns, Rows: {} };
  assert.equal(glGrid(r, CO).empty, true);
});
