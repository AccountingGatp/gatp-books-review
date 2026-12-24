import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine as E, plain } from './engine.js';
import * as F from './fixtures.js';
import { financialGrid, agingGrid, glGrid, accountListGrid, glColumns, inventoryGrid } from '../lib/convert.js';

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

test('custom ranges share the inclusive To date but have independent starts', () => {
  const r = E.reportRanges('2026-03-20', 'custom', 'custom', '2026-02-10', '2026-01-15');
  assert.equal(r.finStart, '2026-02-10');
  assert.equal(r.glStart, '2026-01-15');
  assert.deepEqual(plain(r.glMonths), [['2026-01-15', '2026-01-31'], ['2026-02-01', '2026-02-28'], ['2026-03-01', '2026-03-20']]);
});
test('custom ledger range handles leap years, cross-year ranges, and a single day', () => {
  const r = E.reportRanges('2024-03-01', '3', 'custom', '', '2023-12-30');
  assert.deepEqual(plain(r.glMonths), [['2023-12-30', '2023-12-31'], ['2024-01-01', '2024-01-31'], ['2024-02-01', '2024-02-29'], ['2024-03-01', '2024-03-01']]);
  assert.deepEqual(plain(E.reportRanges('2024-02-29','custom','custom','2024-02-29','2024-02-29').glMonths), [['2024-02-29','2024-02-29']]);
});
test('preset ranges retain current behavior and ignore hidden custom dates', () => {
  const r = E.reportRanges('2026-03-20', '12', 'ytd', '2027-01-01', 'invalid');
  assert.equal(r.finStart, '2025-04-01');
  assert.deepEqual(plain(r.glMonths), [['2026-01-01','2026-01-31'],['2026-02-01','2026-02-28'],['2026-03-01','2026-03-20']]);
  assert.equal(E.reportRanges('2026-03-31','24','month').finStart,'2024-04-01');
});
test('invalid or reversed custom dates are rejected before making requests', () => {
  assert.throws(()=>E.reportRanges('2026-02-30','3','month'),/valid period end/);
  assert.throws(()=>E.reportRanges('2026-03-31','custom','month',''),/Financial reports From date/);
  assert.throws(()=>E.reportRanges('2026-03-31','custom','month','2026-04-01'),/cannot be after/);
  assert.throws(()=>E.reportRanges('2026-03-31','3','custom','','2026-02-29'),/General ledger From date/);
});
test('partial financial periods retain real boundary days and do not flag P&L changes as comparable', () => {
  const r=structuredClone(F.pl);
  const parsed=E.parseReport(financialGrid(r,'pl',CO,{start:'2026-01-20',end:'2026-03-10'}).grid,'pl');
  assert.deepEqual(plain(parsed.cols.map(c=>[c.startDate,c.endDate,c.partial])), [
    ['2026-01-20','2026-01-31',true],
    ['2026-02-01','2026-02-28',false],
    ['2026-03-01','2026-03-10',true],
  ]);
  assert.match(parsed.cols[0].label,/20–31/);
  assert.match(parsed.cols[2].label,/1–10/);
  assert.equal(E.chg([0,100,10000],2,E.DEF,'pl',parsed.cols).hit1,false);
  assert.ok(!E.runFinancials({pl:parsed},{}).some(f=>f.check.startsWith('flux_')));
});
test('single-month API response with Total only is accepted, even for a single day', () => {
  const r={Header:{StartPeriod:'2026-03-10',EndPeriod:'2026-03-10',ReportBasis:'Accrual'},Columns:{Column:[{ColType:'Account'},{ColTitle:'Total',ColType:'Money'}]},Rows:{Row:[{ColData:[{value:'Income'},{value:'100.50'}]}]}};
  const p=E.parseReport(financialGrid(r,'pl',CO).grid,'pl');
  assert.equal(p.cols.length,1);
  assert.equal(p.cols[0].key,'2026-03');
  assert.equal(p.cols[0].endDate,'2026-03-10');
  assert.equal(p.rows[0].vals[0],100.5);
  assert.equal(E.runFinancials({pl:p},{}).length,0);
});
test('net income YTD tie requires a complete fiscal-year start', () => {
  const P=E.parseReport(financialGrid(F.pl,'pl',CO,{start:'2026-01-15',end:'2026-03-31'}).grid,'pl');
  const B=E.parseReport(financialGrid(F.bs,'bs',CO,{start:'2026-01-15',end:'2026-03-31'}).grid,'bs');
  B.rows.find(r=>r.name==='Net Income').vals[2]+=1000;
  assert.ok(!E.runFinancials({pl:P,bs:B},{}).some(f=>f.check==='bs_ni'));
  const P2=E.parseReport(financialGrid(F.pl,'pl',CO).grid,'pl');
  assert.ok(E.runFinancials({pl:P2,bs:B},{}).some(f=>f.check==='bs_ni'));
});

test('reconciliation CSV remains usable without the external spreadsheet reader', () => {
  const grid=E.csvGrid('\uFEFFLakeside Design LLC\r\nReconciliation Summary\r\nAccount,Type,Statement ending date,Reconciled on\r\n"Checking, Inc.",Bank,2026-02-28,2026-03-05\r\n"Amex ""Business""",Credit Card,2026-03-15,2026-03-18');
  assert.equal(E.detectKind(grid),'recon');
  const r=E.parseRecon(grid);
  assert.deepEqual(plain(r.rows.map(x=>x.account)),['Checking, Inc.','Amex "Business"']);
  assert.deepEqual(plain(E.reconStatus(r,{}, {periodEnd:new Date('2026-03-20T00:00:00Z')}).map(x=>[x.late,x.ok])),[[20,false],[5,true]]);
  assert.deepEqual(plain(E.csvGrid('sep=;\r\n"Line 1\nLine 2";a;\r\n')),[['Line 1\nLine 2','a','']]);
  assert.throws(()=>E.csvGrid('"invalid'),/unclosed/);
});

test('reconciliation recognizes title-only, title-first and company-first exports', () => {
  const head = ['Account','Type','Statement ending date','Reconciled on'];
  const row = ['Checking','Bank','2026-02-28','2026-03-05'];
  assert.equal(E.parseRecon([['Reconciliation Summary'],['As of March 31, 2026'],head,row]).company,'');
  assert.equal(E.parseRecon([['Reconciliation Summary'],[CO],head,row]).company, CO);
  assert.equal(E.parseRecon([[CO],['Reconciliation Summary'],head,row]).company, CO);
  assert.equal(E.parseRecon([['History by account'],['March 2026'],head,row]).company, '');
  assert.equal(E.parseRecon([['Reconcile'],['Company: '+CO],head,row]).company, CO);
  assert.equal(E.parseRecon([head,row]).company,'');
});
test('saved reconciliation round trips dates and checks without losing balance-sheet context', () => {
  const input=[['Reconciliation Summary'],['Account','Type','Statement ending date','Reconciled on'],['Checking','Bank','2026-02-28','2026-03-05'],['Amex','Credit Card','2026-03-15','']];
  const a=E.parseRecon(input), saved=plain(E.encodeRecon(a)), b=E.decodeRecon(saved);
  assert.deepEqual(plain(E.encodeRecon(b)),saved);
  const bs=E.parseReport(financialGrid(F.bs,'bs',CO).grid,'bs');
  const ctx={bs,periodEnd:new Date('2026-03-31T00:00:00Z')};
  assert.deepEqual(plain(E.runRecon(a,{},ctx)),plain(E.runRecon(b,{},ctx)));
  assert.ok(E.runRecon(b,{},ctx).some(f=>f.check==='rec_behind'&&f.amount!=null));
  assert.throws(()=>E.decodeRecon({...saved,rows:[{account:'x',stmt:'2026-02-30'}]}),/invalid row/);
});
test('reconciliation uses the period-end balance, infers cards without a Type column and checks statement balances', () => {
  const bs=E.parseReport(financialGrid(F.bs,'bs',CO).grid,'bs');
  const RC=E.parseRecon([['Reconciliation Summary'],['Account','Statement ending date','Reconciled on'],['Checking','2026-02-28','2026-03-05'],['Checking','2026-01-31','2026-02-03'],['Amex','2026-03-15','2026-03-18']]);
  const pe=new Date('2026-03-31T00:00:00Z');
  const rows=E.reconAccounts(RC,{},{bs,periodEnd:pe,stmt:{[E.rkey('Checking')]:{bal:1000,unc:-50}}});
  const chk=rows.find(r=>r.account==='Checking'),amex=rows.find(r=>r.account==='Amex');
  assert.equal(chk.stmt.toISOString().slice(0,10),'2026-02-28');
  assert.equal(chk.status,'behind');
  assert.equal(amex.cc,true);
  assert.equal(amex.status,'current');
  assert.equal(chk.adjusted,950);
  assert.equal(chk.diff,Math.round((chk.books-950)*100)/100);
  const feb=E.reconAccounts(RC,{},{bs,periodEnd:new Date('2026-02-28T00:00:00Z')}).find(r=>r.account==='Checking');
  assert.notEqual(feb.books,chk.books);
  const F2=E.runRecon(RC,{},{bs,periodEnd:pe,stmt:{[E.rkey('Checking')]:{bal:1000,unc:0}}});
  assert.equal(F2.filter(f=>f.check==='rec_behind').length,1);
  assert.ok(F2.some(f=>f.check==='rec_diff'&&f.account==='Checking'));
});

test('reconciliation detects alternate QuickBooks summary column names lower in a worksheet', () => {
  const grid=[['Reconciliation Summary'], ...Array.from({length:16},()=>[]),['Account Name','Account Type','Statement end date','Date reconciled'],['Checking','Bank','2026-03-31','2026-04-03']];
  assert.equal(E.detectKind(grid),'recon');
  const r=E.parseRecon(grid);
  assert.equal(r.rows[0].stmt.toISOString().slice(0,10),'2026-03-31');
  assert.equal(r.rows[0].rec.toISOString().slice(0,10),'2026-04-03');
  assert.equal(E.detectKind([['Account','Reconciliation Date'],['Checking','2026-04-03']]),null);
});

test('workspace snapshots round trip report dates and preserve review working', () => {
  const recon=E.parseRecon([['Account','Statement ending date'],['Checking','2026-03-31']]);
  const saved=E.unpackWorkspace(E.packWorkspace({rep:{recon},status:{f1:'client'},note:{f1:'keep this'},qtext:{f1:'question'},stmtBal:{checking:{bal:100}}}));
  assert.equal(saved.rep.recon.rows[0].stmt.toISOString().slice(0,10),'2026-03-31');
  assert.equal(saved.note.f1,'keep this');
  assert.equal(saved.status.f1,'client');
  assert.equal(saved.stmtBal.checking.bal,100);
});

test('refresh identifies modified, new, unchanged and resolved without matching ambiguous findings', () => {
  const f=(id,name,amount,key='')=>({id,name,amount,check:'uncat',account:'Checking',key,date:new Date('2026-03-31'),detail:String(amount)});
  const old=[f('a','A',100),f('b','B',50),f('c','C',20),f('d','D',1),f('e','D',2)];
  const next=[f('a2','A',200),f('b','B',50),f('f','F',10),f('d2','D',3)];
  const changes=E.compareFindings(old,next);
  assert.equal(changes.modified.length,1);
  assert.equal(changes.modified[0].before.id,'a');
  assert.equal(changes.modified[0].after.id,'a2');
  assert.equal(changes.unchanged.length,1);
  assert.equal(changes.new.length,2);
  assert.equal(changes.resolved.length,3);
});


test('uploaded GL, monthly financials, and aging are bounded by explicit review end', () => {
  const march=E.parseGrid([['Test Client'],['General Ledger'],['March 1 - March 31, 2026'],['Date','Account','Amount'],['03/15/2026','Checking',100]]);
  const april=E.parseGrid([['Test Client'],['General Ledger'],['April 1 - April 30, 2026'],['Date','Account','Amount'],['04/15/2026','Checking',200]]);
  const misleading=E.parseGrid([['Test Client'],['General Ledger'],['March 1 - April 30, 2026'],['Date','Account','Amount'],['03/15/2026','Checking',100]]);
  assert.equal(E.reportEnd('gl',march),'2026-03-31');
  assert.equal(E.reportEnd('gl',april),'2026-04-30');
  assert.equal(E.reportEnd('gl',misleading),'2026-04-30');
  assert.equal(E.periodIssues({gl:march},[],'2026-03-31').length,0);
  assert.equal(E.periodIssues({gl:march},[{obj:april}],'2026-03-31').length,1);
  const pl=E.parseReport([['Test Client'],['Profit and Loss'],['January - April 2026'],['','Jan 2026','Apr 2026'],['Income',1,2]],'pl');
  assert.equal(E.reportEnd('pl',pl),'2026-04-30');
  const ar=E.parseAging([['Test Client'],['A/R Aging Summary'],['As of April 15, 2026'],['Customer','Current','Total'],['Customer A',100,100]],'ar_aging');
  assert.equal(E.reportEnd('ar_aging',ar),'2026-04-15');
  assert.equal(E.periodIssues({pl,ar_aging:ar},[],'2026-03-31').length,2);
});

test('reconciliation excludes later statements and does not infer missing balance evidence', () => {
  const bs=E.parseReport(financialGrid(F.bs,'bs',CO).grid,'bs');
  const rc=E.parseRecon([['Account','Type','Statement ending date','Reconciled on'],['Checking','Bank','2026-02-28','2026-03-03'],['Checking','Bank','2026-04-30','2026-05-03'],['Amex','Credit Card','2026-04-15','2026-04-17']]);
  const pe=new Date('2026-03-31T00:00:00Z');
  const rows=E.reconAccounts(rc,{}, {bs,periodEnd:pe,stmt:{checking:{bal:1000}}});
  const chk=rows.find(x=>x.account==='Checking'),amex=rows.find(x=>x.account==='Amex');
  assert.equal(chk.status,'behind');
  assert.equal(chk.stmt.toISOString().slice(0,10),'2026-02-28');
  assert.equal(chk.diff,null);
  assert.equal(chk.ok,false);
  assert.equal(amex.status,'future');
  assert.equal(amex.stmt,null);
  const partial=E.reconAccounts(rc,{}, {bs,periodEnd:new Date('2026-03-20T00:00:00Z')});
  assert.equal(partial.find(x=>x.account==='Checking').books,null);
  const dated=E.parseReport([['Client'],['Balance Sheet'],['','March 20, 2026'],['Assets'],['Bank Accounts'],['Checking',100]],'bs');
  assert.equal(E.bsCol(dated,new Date('2026-03-20T00:00:00Z')),0);
  assert.equal(E.bsCol(dated,pe),-1);
});

test('a variance against the second prior month independently triggers the highlight', () => {
  const cols=[{key:'2026-01'},{key:'2026-02'},{key:'2026-03'}];
  const c=E.chg([1000,9500,10000],2,E.DEF,'pl',cols);
  assert.equal(c.hit1,false);
  assert.equal(c.hit2,true);
  assert.equal(c.d2,9000);
  assert.equal(c.p2,9);
  assert.equal(E.chg([0,0,10000],2,E.DEF,'pl',cols).p1,null);
});

test('inventory summary preserves leading-zero SKU, decimal quantities, real valuation and total', () => {
  const date='2026-03-31';
  const r=inventoryGrid(F.inventorySummary(date),'inventory_summary',CO,{end:date});
  assert.deepEqual(r.rows[0].cells,['Widget','000123',12.345,123.45,10]);
  assert.equal(r.rows[1].type,'total');
  assert.equal(r.rows[1].cells[3],123.45);
  assert.equal(r.endDate,date);
  assert.equal(r.empty,false);
});
test('inventory detail retains sections, document numbers, transaction and totals', () => {
  const start='2026-03-01',end='2026-03-31';
  const r=inventoryGrid(F.inventoryDetail(start,end),'inventory_detail',CO,{start,end});
  assert.deepEqual(r.rows.map(x=>x.type),['section','data','total']);
  assert.equal(r.rows[1].cells[2],'000001');
  assert.equal(r.rows[1].cells[4],12.345);
  assert.equal(r.rows[2].cells[8],123.45);
  assert.equal(r.startDate,start);
  assert.equal(inventoryGrid({Rows:{}},'inventory_detail',CO,{start,end}).empty,true);
  const saved=E.unpackWorkspace(E.packWorkspace({rep:{inventory_detail:r}}));
  assert.deepEqual(plain(saved.rep.inventory_detail),r);
  assert.equal(E.periodIssues(saved.rep,[],'2026-03-20').length,1);
});
