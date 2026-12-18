# GATP Books Review: QuickBooks Online edition

The Books review app, plus a small server that connects to QuickBooks Online (QBO). Reviewers sign in, pick a client company, choose the period end and click **Pull reports**. The app fetches the reports straight from QBO and runs the same review as with uploaded files.

| Pulled from QBO | API source |
|---|---|
| Profit and Loss by month (accrual) | `reports/ProfitAndLoss` |
| Balance Sheet by month (accrual) | `reports/BalanceSheet` |
| Cash Flow by month | `reports/CashFlow` |
| A/R and A/P Aging Summary as of the period end | `reports/AgedReceivables`, `reports/AgedPayables` |
| Account list (exact account types) | `query: select * from Account` |
| General ledger, one call per month, with Class when the company tracks classes | `reports/GeneralLedger` |

The public QBO Accounting API does **not** expose the reconciliation summary/status, or the QuickBooks Accountant Client Overview → Banking Activity feed. The Account and GeneralLedger APIs return book balances and posted transactions, not authoritative statement-ending dates, cleared bank-feed counts or reconciliation history. Do not infer reconciliation status from them. In QuickBooks, go to **Accounting → Reconcile → Summary** and upload an account-level CSV or Excel file with Account, Type, Statement ending date and Reconciled on columns. Uploading files keeps working for every report. CSV uploads have a local parsing fallback if the external Excel reader cannot load. [Intuit Developer Support: reconciliation status](https://help.developer.intuit.com/s/question/0D5TR00000KQGyp0AH/is-it-is-possible-to-query-reconciliation-status-if-so-please-advise-where-to-find-thisthank-you), [banking feeds](https://help.developer.intuit.com/s/question/0D5TR00001a1LyM0AU/can-you-confirm-the-supported-api-to-fetch-and-post-banking-for-review-pending-bank-feed-transactions-our-automation-pulls-gl-posted-txns-then-needs-to-acceptmatchcategorize-pending-feed-items-and-create-posted-expensetransferdeposit-records).
 
The reconciliation upload is additive: it attaches to the active review without removing any pulled reports or existing in-session findings, notes, or selections. Generic export titles are not company names; a differing named client requires explicit confirmation. Click **Save review** to persist the normalized reconciliation summary in the existing authenticated database. It is restored when the same connected QuickBooks company (realm ID) and exact period end are pulled again. Re-pulling the same client and period also retains an unsaved summary in the current session. Saved summaries for another client or period are not mixed into the active review. Financial statements and general ledger data are fetched from QuickBooks again when reopening a review; the original upload file and full accounting report snapshots are not stored.

Under **Report ranges**, choose **Custom date range** independently for the financial statements or general ledger. Enter each From date, and use the common Period end / To date as the inclusive end date. Aging is always as of that end date. Financial results remain grouped by month (partial boundary months are labeled with the actual days); the ledger fetches each requested month or partial month separately. A single-month statement is supported. Month-over-month P&L findings are withheld when either of the two compared months is partial; the balance sheet net-income tie is checked only when the P&L covers the fiscal year from its beginning. The financial workbook totals are for the selected range, not necessarily year-to-date.

## Reconciliation, variance and PDF (v2)

- **Reconciliation tab** lists every bank and credit card account with its balance per books at the period end (Balance Sheet column for that month, or the GL ending balance). With the Reconcile → Summary upload it shows the last reconciled statement and whether each account is current; a missing Type column no longer treats cards as bank accounts, and older history rows for the same account are no longer flagged. Enter the *Statement ending balance* and *Uncleared transactions* from the QuickBooks reconciliation report: statement + uncleared must equal the books, otherwise a **Statement balance does not match the books** finding and client question are raised. Entries are saved per client and period (`clients/<client>/stmtbal/<period>`).
- **Download menu** (review header and Financials tab): Financials · PDF, Financials · Excel, Review workbook · Excel.
- **Financials · Excel** statements now carry the same variance as the app: change against the previous month and the month before, in $ and %, with pink rows and red figures where the highlight rule is reached, plus a **Variance** sheet with an Explanation column and a **Reconciliation** sheet.
- **Financials · PDF**: cover with highlights and linked contents, charts, each statement for the current month with variance and range total, month-by-month pages (12 months per page, whole dollars), variance analysis, key metrics and the reconciliation status.
- PDF and spreadsheet readers are served from `public/` (`jspdf.umd.min.js` 4.2.1, `jspdf.plugin.autotable.min.js` 5.0.9, `xlsx.full.min.js` 0.18.5) with a CDN fallback, so uploads and downloads work where cdnjs is blocked.

## How it fits together

```
public/index.html      the app (same review engine; adds sign-in, QuickBooks panel, server-backed history)
public/exceljs.min.js  Excel writer used by the downloads
public/jspdf*.js       PDF writer used by Financials · PDF
public/xlsx.full.min.js spreadsheet reader for uploads (CDN fallback)
api/auth.js            team sign-in (one shared password) and sign-out
api/db.js              saved reviews / history (replaces claude.ai storage)
api/qbo/connect.js     starts the Intuit sign-in for one company
api/qbo/callback.js    Intuit returns here; tokens are stored encrypted
api/qbo/companies.js   list and disconnect connected companies
api/qbo/report.js      pulls one report and converts it to the layout the app reads
lib/                   shared server code (tokens and refresh, Neon storage, conversion)
db/schema.sql          the database tables (created automatically; the file is for reference)
test/                  converter and storage tests, browser end-to-end test, fixtures
scripts/mock-server.js local run with a fake QuickBooks and an in-process Postgres
```

The only runtime dependency is `@neondatabase/serverless`, Neon's driver for serverless functions; Vercel installs it from `package.json`. `@electric-sql/pglite` is a dev dependency used only by the local tests.

### Database (Neon Postgres)

| Table | Holds |
|---|---|
| `qbo_connections` | one row per connected company and environment; tokens are encrypted inside `data` |
| `app_docs` | saved reviews and client history (statuses, notes, learned payees, account corrections) |
| `app_locks` | short locks so two requests never refresh the same company's token at once |
| `auth_failures` | sign-in attempts per IP, for the 10-tries-per-15-minutes limit |

The tables are created on first use. You can also run `db/schema.sql` in the Neon SQL Editor beforehand.

How the server handles QBO:
- Access tokens are refreshed automatically. A short lock stops two requests from refreshing at the same time, because Intuit rotates the refresh token.
- Tokens are encrypted (AES-256-GCM) before they are stored.
- If a connection expires or is revoked in QuickBooks, the app shows "connect again".
- Large GL months are split automatically when QuickBooks says a date range is too big.
- The same `index.html` still works as a claude.ai artifact. With no server behind it, it hides the QuickBooks panel and uses the artifact's storage as before.

## Setup

### 1. Intuit developer app
At developer.intuit.com, open your app, then **Keys & credentials**:
- Scope: **Accounting** (`com.intuit.quickbooks.accounting`).
- Add the **Redirect URI**: `https://<your-vercel-domain>/api/qbo/callback`. It must match `QBO_REDIRECT_URI` exactly, including `https` and with no trailing slash.
- Development (sandbox) keys only connect to sandbox companies. To connect real client files, use the **production** keys and set `QBO_ENVIRONMENT=production`. Intuit asks for app details before it issues production keys, such as privacy policy and EULA URLs.

### 2. GitHub and Vercel
1. Push this folder to a GitHub repository.
2. In Vercel: **Add New Project**, import the repository. Framework preset: **Other**. No build command is needed; `vercel.json` sets the output folder to `public`.
3. In the project, go to **Storage**, choose **Neon** (Serverless Postgres), and create or link a database for this project. This sets `DATABASE_URL`. If you already have a Neon project, you can instead add `DATABASE_URL` yourself with the connection string from the Neon console (Connect, pooled connection).
4. Under **Settings, Environment Variables**, add:

| Variable | Value |
|---|---|
| `QBO_CLIENT_ID` | from Intuit Keys & credentials |
| `QBO_CLIENT_SECRET` | from Intuit Keys & credentials |
| `QBO_ENVIRONMENT` | `sandbox` or `production` (must match the keys) |
| `QBO_REDIRECT_URI` | `https://<your-vercel-domain>/api/qbo/callback` |
| `APP_PASSWORD` | the team sign-in password |
| `SESSION_SECRET` | random, at least 32 characters, e.g. `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `DATABASE_URL` | set by the Neon integration, or your Neon connection string (`POSTGRES_URL` also works) |

Optional: `TOKEN_ENCRYPTION_KEY` (a separate key for stored tokens), `SESSION_DAYS` (default 7), `QBO_MINOR_VERSION` (default 75).

5. **Redeploy** after adding or changing variables.

Don't change `SESSION_SECRET` (or `TOKEN_ENCRYPTION_KEY`) after companies are connected. Stored tokens can't be decrypted with a new key, so every company would need to be connected again.

### 3. Use it
1. Open the site and sign in with `APP_PASSWORD`.
2. Under **QuickBooks Online**, click **Connect a company**, sign in to Intuit and choose the client company. As the firm's accountant user you can connect each client file once.
3. Choose the company, the period end and the ranges, then click **Pull reports**. The review runs straight away; save it as before.

Each pull makes about 20 read calls to QuickBooks: 2 for company settings, 6 reports, and 1 per GL month. Intuit counts these as CorePlus calls; the free Builder tier allows 500,000 a month.

## Testing locally

```
npm install                 # once
npm test                    # converter tests (through the app's own parsers and checks) and storage tests on real Postgres SQL
node scripts/mock-server.js # http://localhost:3000, password test-password, fake QuickBooks company
python3 test/e2e.py         # browser run against the mock server (needs Playwright)
```

The fixtures in `test/fixtures.js` follow the documented Reports API JSON shape. After the first pull from a real sandbox company, compare the totals with the same reports in QBO.
