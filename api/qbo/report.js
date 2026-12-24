// GET /api/qbo/report?realm=<id>&kind=<kind>&...
//   kind=info                         -> company name and the settings the pull needs
//   kind=pl|bs|cf  &start&end         -> monthly statement grid
//   kind=ar_aging|ap_aging &asof      -> aging summary grid
//   kind=inventory_summary &asof      -> inventory value at period end
//   kind=inventory_detail &start&end  -> inventory movements in period
//   kind=coa                          -> account list grid
//   kind=gl  &start&end&cls&mc        -> general ledger grid (call once per month)
// Every grid matches the layout of the QuickBooks export the app already reads.
import { send, sendError, query, HttpError, method } from '../../lib/http.js';
import { requireSession } from '../../lib/session.js';
import { qboGet, rememberName } from '../../lib/qbo.js';
import { financialGrid, agingGrid, glGrid, glColumns, accountListGrid, inventoryGrid, tooLarge } from '../../lib/convert.js';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const REPORT = { pl: 'ProfitAndLoss', bs: 'BalanceSheet', cf: 'CashFlow', ar_aging: 'AgedReceivables', ap_aging: 'AgedPayables' };
const LABEL = { pl: 'Profit and Loss', bs: 'Balance Sheet', cf: 'Cash Flow', ar_aging: 'A/R Aging', ap_aging: 'A/P Aging', coa: 'Account list', gl: 'General ledger' };

export function dates(q, ...names) {
  for (const n of names) {
    const v = q[n];
    const t = typeof v === 'string' && ISO.test(v) ? new Date(v + 'T00:00:00Z') : null;
    if (!t || !Number.isFinite(t.getTime()) || t.toISOString().slice(0, 10) !== v || v < '1901-01-01' || v > '2199-12-31') {
      throw new HttpError(400, `Parameter ${n} must be a valid date like 2026-12-31.`, 'bad_date');
    }
  }
  if (names.includes('start') && names.includes('end') && q.start > q.end) {
    throw new HttpError(400, 'From date cannot be after the To date.', 'bad_date');
  }
}

export default async function handler(req, res) {
  try {
    method(req, ['GET']);
    requireSession(req);
    const q = query(req);
    const realm = String(q.realm || '');
    const kind = String(q.kind || '');
    const name = String(q.name || '').slice(0, 200);

    if (kind === 'info') {
      const [ci, pr] = await Promise.all([qboGet(req, realm, `companyinfo/${realm}`), qboGet(req, realm, 'preferences')]);
      const C = ci.CompanyInfo || {}, P = pr.Preferences || {};
      const A = P.AccountingInfoPrefs || {};
      const coName = C.CompanyName || C.LegalName || `Company ${realm}`;
      await rememberName(req, realm, coName).catch(() => {});
      return send(res, 200, {
        name: coName,
        country: C.Country || '',
        fiscalYearStartMonth: C.FiscalYearStartMonth || A.FirstMonthOfFiscalYear || 'January',
        classTracking: !!(A.ClassTrackingPerTxnLine || A.ClassTrackingPerTxn),
        multiCurrency: !!(P.CurrencyPrefs && P.CurrencyPrefs.MultiCurrencyEnabled),
        homeCurrency: (P.CurrencyPrefs && P.CurrencyPrefs.HomeCurrency && P.CurrencyPrefs.HomeCurrency.value) || '',
        inventoryTracking: P.ProductAndServicesPrefs?.QuantityOnHand ?? null,
        reportBasis: (P.ReportPrefs && P.ReportPrefs.ReportBasis) || '',
      });
    }

    if (kind === 'pl' || kind === 'bs' || kind === 'cf') {
      dates(q, 'start', 'end');
      const params = { start_date: q.start, end_date: q.end, summarize_column_by: 'Month' };
      if (kind !== 'cf') params.accounting_method = 'Accrual';
      const r = await qboGet(req, realm, `reports/${REPORT[kind]}`, params);
      const { grid, empty } = financialGrid(r, kind, name, { start: q.start, end: q.end });
      return send(res, 200, { kind, grid, empty, label: `QuickBooks: ${LABEL[kind]}, ${q.start} to ${q.end}` });
    }

    if (kind === 'ar_aging' || kind === 'ap_aging') {
      dates(q, 'asof');
      const r = await qboGet(req, realm, `reports/${REPORT[kind]}`, { report_date: q.asof, aging_method: 'Report_Date' });
      const { grid, empty } = agingGrid(r, kind, name, q.asof);
      return send(res, 200, { kind, grid, empty, label: `QuickBooks: ${LABEL[kind]} as of ${q.asof}` });
    }

    if (kind === 'inventory_summary' || kind === 'inventory_detail') {
      const summary = kind === 'inventory_summary';
      if (summary) dates(q, 'asof'); else dates(q, 'start', 'end');
      const end = summary ? q.asof : q.end;
      const endpoint = summary ? 'InventoryValuationSummary' : 'InventoryValuationDetail';
      const r = await qboGet(req, realm, 'reports/' + endpoint, summary
        ? { report_date: end } : { start_date: q.start, end_date: end });
      if (tooLarge(r)) throw new HttpError(422, 'QuickBooks cannot return the full inventory report. Export it directly in QuickBooks.', 'too_large');
      const H = r.Header || {};
      const returnedDate = (H.Option || []).find?.(x => x.Name === 'report_date')?.Value || H.EndPeriod;
      if ((returnedDate && returnedDate !== end) || (!summary && H.StartPeriod && H.StartPeriod !== q.start)) {
        throw new HttpError(502, 'QuickBooks returned inventory for a different date range. Report not imported.', 'bad_report_range');
      }
      const report = inventoryGrid(r, kind, name, { start: summary ? null : q.start, end });
      if (!report.empty && !report.labels.length) throw new HttpError(502, 'QuickBooks returned inventory without report columns.', 'bad_report');
      return send(res, 200, { kind, report, empty: report.empty, label: 'QuickBooks: ' + report.title + (summary ? ' as of ' + end : ' ' + q.start + ' to ' + end) });
    }

    if (kind === 'coa') {
      const all = [];
      for (let start = 1; start < 20000; start += 1000) {
        const r = await qboGet(req, realm, 'query', { query: `select * from Account startposition ${start} maxresults 1000` });
        const page = (r.QueryResponse && r.QueryResponse.Account) || [];
        all.push(...page);
        if (page.length < 1000) break;
      }
      const { grid, empty } = accountListGrid(all, name);
      return send(res, 200, { kind, grid, empty, label: `QuickBooks: ${LABEL.coa} (${all.length} accounts)` });
    }

    if (kind === 'gl') {
      dates(q, 'start', 'end');
      const cols = glColumns({ classTracking: q.cls === '1', multiCurrency: q.mc === '1' });
      const r = await qboGet(req, realm, 'reports/GeneralLedger', {
        start_date: q.start, end_date: q.end, accounting_method: 'Accrual', columns: cols.join(','),
      });
      if (tooLarge(r)) throw new HttpError(422, 'This date range has too many lines for one QuickBooks request.', 'too_large');
      const { grid, empty } = glGrid(r, name);
      return send(res, 200, { kind, grid, empty, label: `QuickBooks GL ${q.start} to ${q.end}` });
    }

    throw new HttpError(400, 'Unknown report kind.', 'bad_kind');
  } catch (e) {
    return sendError(res, e);
  }
}
