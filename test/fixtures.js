// QuickBooks Online Reports API responses for a fictional company, built in the
// documented JSON shape (Header / Columns / nested Rows with Header, Rows, Summary).
const months = ['2026-01', '2026-02', '2026-03'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const last = ym => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const f = n => (Math.round(n * 100) / 100).toFixed(2);
const sum = a => a.reduce((s, x) => s + x, 0);

function monthCols(withTotal = true) {
  const c = [{ ColTitle: '', ColType: 'Account', MetaData: [{ Name: 'ColKey', Value: 'account' }] }];
  for (const ym of months) {
    const [y, m] = ym.split('-');
    c.push({ ColTitle: `${MON[+m - 1]} ${y}`, ColType: 'Money', MetaData: [{ Name: 'StartDate', Value: `${ym}-01` }, { Name: 'EndDate', Value: last(ym) }, { Name: 'ColKey', Value: `${MON[+m - 1]} ${y}` }] });
  }
  if (withTotal) c.push({ ColTitle: 'Total', ColType: 'Money', MetaData: [{ Name: 'ColKey', Value: 'total' }] });
  return { Column: c };
}
const data = (name, vals, id, total = true) => ({ ColData: [{ value: name, id: String(id || 1) }, ...vals.map(v => ({ value: f(v) })), ...(total ? [{ value: f(sum(vals)) }] : [])], type: 'Data' });
const blankHead = (name, n) => ({ ColData: [{ value: name }, ...Array(n).fill({ value: '' })] });
const sec = (name, rows, totalVals, group, n, total = true) => ({
  Header: blankHead(name, n), Rows: { Row: rows }, Summary: { ColData: [{ value: 'Total ' + name }, ...totalVals.map(v => ({ value: f(v) })), ...(total ? [{ value: f(sum(totalVals)) }] : [])] }, type: 'Section', ...(group ? { group } : {}),
});
const add = (...xs) => xs[0].map((_, i) => sum(xs.map(x => x[i])));
const neg = x => x.map(v => -v);

// ---- Profit and Loss ----
const sales = [42000, 39500, 61000], services = [8000, 8200, 7900];
const cogsMat = [15000, 14200, 22800];
const rent = [4500, 4500, 4500], electric = [380, 410, 2900], water = [90, 95, 88], wages = [12000, 12000, 12500], meals = [210, 0, 980], uncat = [0, 0, 1250];
const income = add(sales, services), cogs = cogsMat, gp = add(income, neg(cogs));
const util = add(electric, water);
const exp = add(rent, util, wages, meals, uncat);
const noi = add(gp, neg(exp));
const intInc = [12, 14, 15];
const ni = add(noi, intInc);
const n = months.length + 1;

export const pl = {
  Header: { ReportName: 'ProfitAndLoss', ReportBasis: 'Accrual', StartPeriod: '2026-01-01', EndPeriod: '2026-03-31', SummarizeColumnsBy: 'Month', Currency: 'USD', Option: [{ Name: 'NoReportData', Value: 'false' }] },
  Columns: monthCols(),
  Rows: { Row: [
    sec('Income', [data('Sales', sales, 1), data('Services', services, 2)], income, 'Income', n),
    sec('Cost of Goods Sold', [data('Materials', cogsMat, 3)], cogs, 'COGS', n),
    { Summary: { ColData: [{ value: 'Gross Profit' }, ...gp.map(v => ({ value: f(v) })), { value: f(sum(gp)) }] }, type: 'Section', group: 'GrossProfit' },
    sec('Expenses', [
      data('Rent Expense', rent, 4),
      { Header: blankHead('Utilities', n), Rows: { Row: [data('Electric', electric, 5), data('Water', water, 6)] }, Summary: { ColData: [{ value: 'Total Utilities' }, ...util.map(v => ({ value: f(v) })), { value: f(sum(util)) }] }, type: 'Section' },
      data('Wages', wages, 7), data('Meals', meals, 8), data('Uncategorized Expense', uncat, 9),
    ], exp, 'Expenses', n),
    { Summary: { ColData: [{ value: 'Net Operating Income' }, ...noi.map(v => ({ value: f(v) })), { value: f(sum(noi)) }] }, type: 'Section', group: 'NetOperatingIncome' },
    sec('Other Income', [data('Interest Income', intInc, 10)], intInc, 'OtherIncome', n),
    { Summary: { ColData: [{ value: 'Net Other Income' }, ...intInc.map(v => ({ value: f(v) })), { value: f(sum(intInc)) }] }, type: 'Section', group: 'NetOtherIncome' },
    { Summary: { ColData: [{ value: 'Net Income' }, ...ni.map(v => ({ value: f(v) })), { value: f(sum(ni)) }] }, type: 'Section', group: 'NetIncome' },
  ] },
};

// ---- Balance Sheet (balances; NI cumulative) ----
const cumNI = ni.map((_, i) => sum(ni.slice(0, i + 1)));
const ar = [30000, 33000, 52000], ufunds = [0, 0, 2400], equip = [60000, 60000, 60000], accum = [-12000, -12500, -13000];
const ap = [9000, 9500, 14000], cc = [2100, 1900, 3800], re = [40000, 40000, 40000];
const liab = add(ap, cc);
const checking = cumNI.map((v, i) => liab[i] + re[i] + v - ar[i] - ufunds[i] - equip[i] - accum[i]);
const bank = checking, oca = ufunds, curA = add(bank, ar, oca), fixed = add(equip, accum), assets = add(curA, fixed);
const eq = add(re, cumNI);
const bsCols = () => { const c = monthCols(false); return c; };
const bsData = (name, vals, id) => data(name, vals, id, false);
const bsSec = (name, rows, vals, group) => sec(name, rows, vals, group, months.length, false);
export const bs = {
  Header: { ReportName: 'BalanceSheet', ReportBasis: 'Accrual', StartPeriod: '2026-01-01', EndPeriod: '2026-03-31', SummarizeColumnsBy: 'Month', Option: [{ Name: 'NoReportData', Value: 'false' }] },
  Columns: bsCols(),
  Rows: { Row: [
    { Header: blankHead('ASSETS', months.length), Rows: { Row: [
      bsSec('Current Assets', [
        bsSec('Bank Accounts', [bsData('Checking', checking, 20)], bank, 'BankAccounts'),
        bsSec('Accounts Receivable', [bsData('Accounts Receivable (A/R)', ar, 21)], ar, 'AR'),
        bsSec('Other Current Assets', [bsData('Undeposited Funds', ufunds, 22)], oca, 'OtherCurrentAssets'),
      ], curA, 'CurrentAssets'),
      bsSec('Fixed Assets', [bsData('Equipment', equip, 23), bsData('Accumulated Depreciation', accum, 24)], fixed, 'FixedAssets'),
    ] }, Summary: { ColData: [{ value: 'TOTAL ASSETS' }, ...assets.map(v => ({ value: f(v) }))] }, type: 'Section', group: 'TotalAssets' },
    { Header: blankHead('LIABILITIES AND EQUITY', months.length), Rows: { Row: [
      bsSec('Liabilities', [bsSec('Current Liabilities', [
        bsSec('Accounts Payable', [bsData('Accounts Payable (A/P)', ap, 30)], ap, 'AP'),
        bsSec('Credit Cards', [bsData('Amex', cc, 31)], cc, 'CreditCards'),
      ], liab, 'CurrentLiabilities')], liab, 'Liabilities'),
      bsSec('Equity', [bsData('Retained Earnings', re, 32), { ColData: [{ value: 'Net Income' }, ...cumNI.map(v => ({ value: f(v) }))], type: 'Data' }], eq, 'Equity'),
    ] }, Summary: { ColData: [{ value: 'TOTAL LIABILITIES AND EQUITY' }, ...add(liab, eq).map(v => ({ value: f(v) }))] }, type: 'Section', group: 'TotalLiabilitiesAndEquity' },
  ] },
};

// ---- A/R aging ----
const agCols = { Column: [
  { ColTitle: '', ColType: 'Customer' }, { ColTitle: 'Current', ColType: 'Money', MetaData: [{ Name: 'ColKey', Value: 'current' }] },
  { ColTitle: '1 - 30', ColType: 'Money' }, { ColTitle: '31 - 60', ColType: 'Money' }, { ColTitle: '61 - 90', ColType: 'Money' },
  { ColTitle: '91 and over', ColType: 'Money' }, { ColTitle: 'Total', ColType: 'Money', MetaData: [{ Name: 'ColKey', Value: 'total' }] },
] };
const ag = (name, v, id) => ({ ColData: [{ value: name, id: String(id) }, ...v.map(x => ({ value: x ? f(x) : '' })), { value: f(sum(v)) }] });
export const arAging = {
  Header: { ReportName: 'AgedReceivables', StartPeriod: '2026-03-31', EndPeriod: '2026-03-31', Option: [{ Name: 'report_date', Value: '2026-03-31' }, { Name: 'NoReportData', Value: 'false' }] },
  Columns: agCols,
  Rows: { Row: [
    ag('Acme Corp', [20000, 5000, 0, 0, 0], 1),
    { Header: { ColData: [{ value: 'Bright Dental' }, { value: '' }, { value: '' }, { value: '' }, { value: '' }, { value: '' }, { value: '' }] }, Rows: { Row: [ag('Bright Dental:Downtown', [8000, 0, 0, 0, 9000], 3), ag('Bright Dental:Uptown', [5000, 0, 0, 0, 0], 4)] }, Summary: { ColData: [{ value: 'Total Bright Dental' }, { value: '13000.00' }, { value: '' }, { value: '' }, { value: '' }, { value: '9000.00' }, { value: '22000.00' }] }, type: 'Section' },
    ag('Zen Studio', [5000, 0, 0, 0, 0], 5),
    { Summary: { ColData: [{ value: 'TOTAL' }, { value: '38000.00' }, { value: '5000.00' }, { value: '' }, { value: '' }, { value: '9000.00' }, { value: '52000.00' }] }, type: 'Section', group: 'GrandTotal' },
  ] },
};

// ---- General ledger, one month ----
const glColsDef = [['tx_date', 'Date', 'Date'], ['txn_type', 'Transaction Type', 'String'], ['doc_num', 'Num', 'String'], ['name', 'Name', 'String'], ['memo', 'Memo/Description', 'String'], ['split_acc', 'Split', 'String'], ['klass_name', 'Class', 'String'], ['subt_nat_amount', 'Amount', 'Money'], ['rbal_nat_amount', 'Balance', 'Money']];
const glRow = (d, type, num, name, memo, split, cls, amt, bal) => ({ ColData: [{ value: d }, { value: type, id: '1' }, { value: num }, { value: name, id: '9' }, { value: memo }, { value: split, id: '2' }, { value: cls }, { value: f(amt) }, { value: f(bal) }], type: 'Data' });
const begRow = bal => ({ ColData: [{ value: 'Beginning Balance' }, { value: '' }, { value: '' }, { value: '' }, { value: '' }, { value: '' }, { value: '' }, { value: '' }, { value: f(bal) }], type: 'Data' });
const glSec = (name, rows, total) => ({ Header: { ColData: [{ value: name, id: '1' }, ...Array(8).fill({ value: '' })] }, Rows: { Row: rows }, Summary: { ColData: [{ value: 'Total for ' + name }, ...Array(6).fill({ value: '' }), { value: f(total) }, { value: '' }] }, type: 'Section' });
export function gl(ym) {
  const d = dd => `${ym}-${String(dd).padStart(2, '0')}`;
  const big = ym === '2026-03';
  return {
    Header: { ReportName: 'GeneralLedger', ReportBasis: 'Accrual', StartPeriod: `${ym}-01`, EndPeriod: last(ym), Option: [{ Name: 'NoReportData', Value: 'false' }] },
    Columns: { Column: glColsDef.map(([k, t, ty]) => ({ ColTitle: t, ColType: ty, MetaData: [{ Name: 'ColKey', Value: k }] })) },
    Rows: { Row: [
      glSec('Checking', [begRow(10000), glRow(d(1), 'Check', '1001', 'Lakeview Properties', 'Rent', 'Rent Expense', 'Admin', -4500, 5500), glRow(d(9), 'Expense', '', 'Pepco', 'Electric', 'Electric', '', big ? -2900 : -380, big ? 2600 : 5120), glRow(d(15), 'Expense', '', '', 'Card payment', 'Uncategorized Expense', '', big ? -1250 : -10, big ? 1350 : 5110)], -4500 - (big ? 2900 : 380) - (big ? 1250 : 10)),
      { Header: { ColData: [{ value: 'Utilities' }, ...Array(8).fill({ value: '' })] }, Rows: { Row: [
        glSec('Electric', [glRow(d(9), 'Expense', '', 'Pepco', 'Electric', 'Checking', '', big ? 2900 : 380, big ? 2900 : 380)], big ? 2900 : 380),
      ] }, Summary: { ColData: [{ value: 'Total for Utilities with sub-accounts' }, ...Array(6).fill({ value: '' }), { value: f(big ? 2900 : 380) }, { value: '' }] }, type: 'Section' },
      glSec('Rent Expense', [glRow(d(1), 'Check', '1001', 'Lakeview Properties', 'Rent', 'Checking', 'Admin', 4500, 4500)], 4500),
      glSec('Uncategorized Expense', [glRow(d(15), 'Expense', '', '', 'Card payment', 'Checking', '', big ? 1250 : 10, big ? 1250 : 10)], big ? 1250 : 10),
      { Summary: { ColData: [{ value: 'TOTAL' }, ...Array(6).fill({ value: '' }), { value: '0.00' }, { value: '' }] }, type: 'Section', group: 'GrandTotal' },
    ] },
  };
}

export const accounts = [
  { Name: 'Checking', FullyQualifiedName: 'Checking', AccountType: 'Bank', AccountSubType: 'Checking', CurrentBalance: 1350, Active: true },
  { Name: 'Undeposited Funds', FullyQualifiedName: 'Undeposited Funds', AccountType: 'Other Current Asset', AccountSubType: 'UndepositedFunds', CurrentBalance: 2400, Active: true },
  { Name: 'Accounts Receivable (A/R)', FullyQualifiedName: 'Accounts Receivable (A/R)', AccountType: 'Accounts Receivable', AccountSubType: 'AccountsReceivable', CurrentBalance: 52000, Active: true },
  { Name: 'Accumulated Depreciation', FullyQualifiedName: 'Accumulated Depreciation', AccountType: 'Fixed Asset', AccountSubType: 'AccumulatedDepreciation', CurrentBalance: -13000, Active: true },
  { Name: 'Utilities', FullyQualifiedName: 'Utilities', AccountType: 'Expense', AccountSubType: 'Utilities', CurrentBalance: 0, Active: true },
  { Name: 'Electric', FullyQualifiedName: 'Utilities:Electric', AccountType: 'Expense', AccountSubType: 'Utilities', CurrentBalance: 0, Active: true },
  { Name: 'Rent Expense', FullyQualifiedName: 'Rent Expense', AccountType: 'Expense', AccountSubType: 'RentOrLeaseOfBuildings', CurrentBalance: 0, Active: true },
  { Name: 'Uncategorized Expense', FullyQualifiedName: 'Uncategorized Expense', AccountType: 'Expense', AccountSubType: 'OtherMiscellaneousServiceCost', CurrentBalance: 0, Active: true },
  { Name: 'Interest Income', FullyQualifiedName: 'Interest Income', AccountType: 'Other Income', AccountSubType: 'InterestEarned', CurrentBalance: 0, Active: true },
  { Name: 'Amex', FullyQualifiedName: 'Amex', AccountType: 'Credit Card', AccountSubType: 'CreditCard', CurrentBalance: 3800, Active: true },
];

export function inventorySummary(asOf) {
  const cd = cells => cells.map(value => ({ value }));
  return {
    Header: { ReportName: 'InventoryValuationSummary', EndPeriod: asOf, Currency: 'USD', Option: [{ Name: 'report_date', Value: asOf }] },
    Columns: { Column: ['','SKU','Qty','Asset Value','Avg Cost'].map((ColTitle,i)=>({ColTitle,ColType:i===0?'ProductsAndService':'Money'})) },
    Rows: { Row: [
      { ColData: cd(['Widget','000123','12.345','123.45','10.00']) },
      { ColData: cd(['TOTAL','','','123.45','']), group:'GrandTotal' },
    ] },
  };
}
export function inventoryDetail(start,end) {
  const cd = cells => cells.map(value => ({ value }));
  return {
    Header: { ReportName: 'InventoryValuationDetail', StartPeriod: start, EndPeriod: end, Currency: 'USD' },
    Columns: { Column: ['Date','Transaction Type','Num','Name','Qty','Rate','FIFO Cost','Qty On Hand','Asset Value'].map(ColTitle=>({ColTitle})) },
    Rows: { Row: [{
      Header: { ColData: cd(['Widget']) },
      Rows: { Row: [{ ColData: cd([start,'Bill','000001','Supplier','12.345','10.00','123.45','12.345','123.45']) }] },
      Summary: { ColData: cd(['Total for Widget','','','','12.345','','123.45','12.345','123.45']) },
    }] },
  };
}
