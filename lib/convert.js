// Turns QuickBooks Online Reports API JSON into the same row/column "grid" that the
// app reads from a QuickBooks CSV/Excel export. The app's existing parsers
// (parseGrid, parseReport, parseAging, parseAccountList) then work unchanged.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const arr = x => (Array.isArray(x) ? x : x == null ? [] : [x]);
const val = c => (c && c.value != null ? String(c.value) : '');
const meta = (col, name) => {
  const m = arr(col && col.MetaData).find(x => x && x.Name === name);
  return m ? String(m.Value) : '';
};

export function longDate(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso || '');
  return `${LONG[+m[2] - 1]} ${+m[3]}, ${m[1]}`;
}

function periodText(start, end) {
  const a = String(start || '').match(/^(\d{4})-(\d{2})/), b = String(end || '').match(/^(\d{4})-(\d{2})/);
  if (!a || !b) return [start, end].filter(Boolean).join(' - ');
  const ma = LONG[+a[2] - 1], mb = LONG[+b[2] - 1];
  if (a[1] === b[1]) return ma === mb ? `${ma} ${a[1]}` : `${ma} - ${mb} ${a[1]}`;
  return `${ma} ${a[1]} - ${mb} ${b[1]}`;
}

function columns(report) {
  return arr(report && report.Columns && report.Columns.Column).map(c => ({
    title: c.ColTitle || '',
    type: c.ColType || '',
    key: meta(c, 'ColKey'),
    start: meta(c, 'StartDate'),
    end: meta(c, 'EndDate'),
  }));
}

// "Jan 2026" style month header, from the column's dates when present.
function monthTitle(c) {
  if (/^total$/i.test(c.title) || /^total$/i.test(c.key)) return 'Total';
  const d = c.end || c.start;
  const m = String(d).match(/^(\d{4})-(\d{2})/);
  if (m && c.type !== 'Account') return `${MONTHS[+m[2] - 1]} ${m[1]}`;
  return c.title;
}

const stripTotal = s => String(s).replace(/^total(\s+for)?\s*/i, '').trim();

// Walk the nested Rows tree into flat rows.
//   mode 'report': financial statements (header label row, rows, total row)
//   mode 'gl'    : general ledger (same, but "Total for <account>")
function flatten(rows, width, mode, out = []) {
  for (const r of arr(rows && rows.Row)) {
    const isSection = r.type === 'Section' || r.Header || r.Rows || r.Summary;
    if (!isSection) {
      const cd = arr(r.ColData);
      if (!cd.length) continue;
      out.push(pad(cd.map(val), width));
      continue;
    }
    const head = r.Header ? arr(r.Header.ColData).map(val) : null;
    const label = head ? head[0] : '';
    if (head) {
      out.push(pad([label], width));
      // A header that carries its own amounts (rare): keep them as a line of their own.
      if (head.slice(1).some(v => v !== '')) out.push(pad(head, width));
    }
    if (r.Rows) flatten(r.Rows, width, mode, out);
    if (r.Summary) {
      const s = arr(r.Summary.ColData).map(val);
      if (label && /^total\b/i.test(s[0] || '') && stripTotal(s[0]).toLowerCase() !== label.toLowerCase()) {
        s[0] = (mode === 'gl' ? 'Total for ' : 'Total ') + label;
      }
      out.push(pad(s, width));
    }
  }
  return out;
}

function pad(a, n) {
  const r = a.slice(0, n);
  while (r.length < n) r.push('');
  return r;
}

const noData = report => arr(report && report.Header && report.Header.Option).some(o => o && o.Name === 'NoReportData' && String(o.Value) === 'true');

export function tooLarge(report) {
  const s = JSON.stringify((report && report.Rows) || {});
  return /unable to display more data|reduce the date range/i.test(s);
}

const TITLES = { pl: 'Profit and Loss', bs: 'Balance Sheet', cf: 'Statement of Cash Flows', ar_aging: 'A/R Aging Summary', ap_aging: 'A/P Aging Summary' };

// P&L, Balance Sheet, Cash Flow by month.
export function financialGrid(report, kind, companyName, requested = {}) {
  const H = report.Header || {};
  const cols = columns(report);
  const width = cols.length;
  const company = companyName || '';
  const start = requested.start || H.StartPeriod, end = requested.end || H.EndPeriod;
  const basis = H.ReportBasis ? `${H.ReportBasis} Basis` : '';
  const grid = [
    [company || 'Company'],
    [TITLES[kind]],
    [start && end ? 'Report range: ' + start + ' to ' + end : periodText(H.StartPeriod, H.EndPeriod)],
  ];
  if (basis) grid.push([basis]);
  // Some single-month results return an Account and Total column only.
  const singleMonth = start && end && start.slice(0, 7) === end.slice(0, 7);
  grid.push(cols.map((c, i) => {
    if (i === 0) return '';
    if (singleMonth && width === 2) {
      const [y, m] = end.split('-');
      return `${MONTHS[+m - 1]} ${y}`;
    }
    return monthTitle(c);
  }));
  flatten(report.Rows, width, 'report', grid);
  return { grid, empty: noData(report) };
}

// A/R or A/P Aging Summary as of a date.
export function agingGrid(report, kind, companyName, asOf) {
  const H = report.Header || {};
  const cols = columns(report);
  const width = cols.length;
  const head = cols.map((c, i) => (i === 0 ? '' : c.title || c.key));
  // The app needs columns named "Current" and "Total".
  const ti = head.findIndex((h, i) => i > 0 && /^total$/i.test(h));
  if (ti < 0 && width > 1) head[width - 1] = 'Total';
  const ci = head.findIndex((h, i) => i > 0 && /^current$/i.test(h));
  if (ci < 0 && width > 2) head[1] = 'Current';
  const grid = [
    [companyName || 'Company'],
    [TITLES[kind]],
    [`As of ${longDate(asOf || H.EndPeriod || H.ReportDate || '')}`],
    head,
  ];
  // Only customer/vendor lines and the grand total: sub-customer section totals
  // would otherwise be counted twice.
  const walk = (rows, depth) => {
    for (const r of arr(rows && rows.Row)) {
      const isSection = r.type === 'Section' || r.Header || r.Rows || r.Summary;
      if (!isSection) { const cd = arr(r.ColData); if (cd.length) grid.push(pad(cd.map(val), width)); continue; }
      if (r.Header) {
        const h = arr(r.Header.ColData).map(val);
        if (h.slice(1).some(v => v !== '')) grid.push(pad(h, width));
      }
      if (r.Rows) walk(r.Rows, depth + 1);
      if (r.Summary && depth === 0 && (!r.Header || r.group === 'GrandTotal')) {
        const s = arr(r.Summary.ColData).map(val);
        s[0] = 'TOTAL';
        grid.push(pad(s, width));
      }
    }
  };
  walk(report.Rows, 0);
  return { grid, empty: noData(report) };
}

// Column keys we request from the GeneralLedger report, and the export headings the app knows.
export const GL_LABELS = {
  tx_date: 'Date',
  txn_type: 'Transaction Type',
  doc_num: 'Num',
  name: 'Name',
  memo: 'Memo/Description',
  split_acc: 'Split',
  klass_name: 'Class',
  subt_nat_amount: 'Amount',
  subt_nat_home_amount: 'Amount',
  rbal_nat_amount: 'Balance',
  rbal_nat_home_amount: 'Balance',
};

export function glColumns({ classTracking, multiCurrency }) {
  const amt = multiCurrency ? ['subt_nat_home_amount', 'rbal_nat_home_amount'] : ['subt_nat_amount', 'rbal_nat_amount'];
  return ['tx_date', 'txn_type', 'doc_num', 'name', 'memo', 'split_acc', ...(classTracking ? ['klass_name'] : []), ...amt];
}

const TITLE_KEYS = [
  [/^date$/i, 'tx_date'], [/transaction type/i, 'txn_type'], [/^(num|no\.?)$/i, 'doc_num'], [/^name$/i, 'name'],
  [/memo/i, 'memo'], [/^split$/i, 'split_acc'], [/^class$/i, 'klass_name'], [/amount/i, 'subt_nat_amount'], [/balance/i, 'rbal_nat_amount'],
];

export function glGrid(report, companyName) {
  const H = report.Header || {};
  const cols = columns(report);
  const width = cols.length;
  const head = cols.map(c => {
    if (GL_LABELS[c.key]) return GL_LABELS[c.key];
    const t = TITLE_KEYS.find(([re]) => re.test(c.title));
    return t ? GL_LABELS[t[1]] : c.title;
  });
  const grid = [
    [companyName || 'Company'],
    ['General Ledger'],
    [H.StartPeriod && H.EndPeriod ? 'Report range: ' + H.StartPeriod + ' to ' + H.EndPeriod : periodText(H.StartPeriod, H.EndPeriod)],
    [],
    head,
  ];
  flatten(report.Rows, width, 'gl', grid);
  const hasLines = grid.slice(5).some(r => /^\d{4}-\d{2}-\d{2}$/.test(String(r[head.indexOf('Date')] || '')));
  return { grid, empty: noData(report) || !hasLines };
}

// Chart of accounts from the Account entity (exact types for the app's account typing).
const spaced = s => String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');

export function accountListGrid(accounts, companyName) {
  const grid = [[companyName || 'Company'], ['Account List'], [], ['Full name', 'Type', 'Detail type', 'Description', 'Balance', 'Account #', 'Active']];
  const list = [...accounts].sort((a, b) => String(a.FullyQualifiedName || a.Name).localeCompare(String(b.FullyQualifiedName || b.Name)));
  for (const a of list) {
    grid.push([
      a.FullyQualifiedName || a.Name || '',
      a.AccountType || '',
      spaced(a.AccountSubType),
      a.Description || '',
      a.CurrentBalance != null ? String(a.CurrentBalance) : '',
      a.AcctNum || '',
      a.Active === false ? 'No' : 'Yes',
    ]);
  }
  return { grid, empty: !list.length };
}

// Inventory reports are supporting schedules, not financial statement or GL
// inputs. Keep QBO's own item rows, section headers and totals without
// recomputing FIFO or substituting today's quantity for a historical balance.
export function inventoryGrid(report, kind, companyName, requested) {
  const H = report.Header || {};
  const cols = columns(report);
  const labels = cols.map((c, i) => c.title || (i === 0 ? (kind === 'inventory_summary' ? 'Product/Service' : 'Date') : c.key || c.type || 'Column ' + (i + 1)));
  const numeric = labels.map(h => /^(qty|quantity)( on hand)?$|^(avg cost|average cost|asset value|rate|fifo cost|amount|cost|exchange rate)$/i.test(h.trim()));
  const rows = [];
  const walk = source => {
    for (const r of arr(source && source.Row)) {
      const append = (data, type) => {
        if (!data) return;
        const cells = pad(arr(data).map(val), labels.length).map((v, i) => {
          const str = v.trim();
          if (!numeric[i] || !str) return str ? v : null;
          const n = str.replace(/,/g, '').replace(/^\((.*)\)$/, '-$1');
          return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(n) && Number.isFinite(Number(n)) ? Number(n) : v;
        });
        if (cells.some(v => v !== null)) rows.push({ type, cells });
      };
      append(r.Header?.ColData, 'section');
      append(r.ColData, r.group === 'GrandTotal' || /^total(?:\s|$)/i.test(val(arr(r.ColData)[0])) ? 'total' : 'data');
      if (r.Rows) walk(r.Rows);
      append(r.Summary?.ColData, 'total');
    }
  };
  walk(report.Rows);
  return {
    company: companyName || 'Company',
    title: kind === 'inventory_summary' ? 'Inventory Valuation Summary' : 'Inventory Valuation Detail',
    startDate: requested.start || null, endDate: requested.end,
    currency: H.Currency || '', labels, numeric, rows,
    empty: noData(report) || !rows.some(r => r.type === 'data'),
  };
}
