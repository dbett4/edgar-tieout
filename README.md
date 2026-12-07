# EDGAR Tie-Out

EDGAR Tie-Out reads a public company's SEC XBRL data and runs three close tie-out checks on its latest 10-K or 10-Q in integer cents. It also compares fiscal periods, runs a lab of close faults and balanced reclassifications, and exposes the same engine as a stdio MCP server.

Live web app: [edgar-tieout.dbett4.workers.dev](https://edgar-tieout.dbett4.workers.dev)

## Data sources

The app has two sources, and every schedule names the one it used.

The bundled snapshots cover seven filers: AAPL, MSFT, NVDA, WK, INTU, NET, and DDOG. `npm run snapshots` captured them from `data.sec.gov/api/xbrl/companyfacts/` and from each filing's rendered statement pages. The app uses them by default, so the home page and the tests make no network calls.

A live lookup runs when a request sets `live=1` or a visitor ticks "Live SEC refresh". It accepts any ticker in SEC's `company_tickers.json` or any CIK. It reads the Company Facts JSON for the concepts the engine uses, keeps the three latest 10-K and eight latest 10-Q filings, and then reads `FilingSummary.xml` and the balance sheet, income statement, and cash flow pages for the requested filing. Each request sends a contact `User-Agent` and rejects redirects. A Worker isolate caches live results for 10 minutes, and live responses carry `Cache-Control: public, max-age=300, s-maxage=600`.

When SEC fails during a live lookup for one of the seven bundled filers, the app serves the snapshot and shows the SEC error above the schedule. For any other ticker it returns 404, 422, or 503 with the reason.

## Bundled filings

| Ticker | Filer | Latest 10-K period end | SEC accession | Total assets | Verdict | Max check variance |
| --- | --- | --- | --- | --- | --- | --- |
| `AAPL` | Apple Inc. | 2026-09-26 | `0000320193-26-000026` | $404,548,000,000.00 | 3/3 TIED | $0.00 |
| `MSFT` | Microsoft Corp | 2026-06-30 | `0001193125-26-323660` | $758,376,000,000.00 | 3/3 TIED | $0.00 |
| `NVDA` | NVIDIA Corp | 2026-01-25 | `0001045810-26-000021` | $206,803,000,000.00 | 3/3 TIED | $0.00 |
| `WK` | Workiva Inc | 2025-12-31 | `0001445305-26-000016` | $1,493,571,000.00 | 3/3 TIED | $0.00 |
| `INTU` | Intuit Inc. | 2026-07-31 | `0000896878-26-000037` | $36,786,000,000.00 | 3/3 TIED | $0.00 |
| `NET` | Cloudflare, Inc. | 2025-12-31 | `0001477333-26-000016` | $6,036,256,000.00 | 3/3 TIED | $0.00 |
| `DDOG` | Datadog, Inc. | 2025-12-31 | `0001628280-26-008819` | $6,643,844,000.00 | 3/3 TIED | $0.00 |

## Live results on 2026-12-07

`node scripts/live-probe.ts` ran these 10-K checks against live SEC data. A REVIEW result means the filing does not tag enough data for the engine to decide, so the engine does not call it drift.

| Ticker | Period end | Balance sheet | Cash flow to balance sheet | Net income |
| --- | --- | --- | --- | --- |
| ORCL | 2026-05-31 | TIED | TIED | TIED |
| SNOW | 2026-01-31 | TIED | TIED | TIED |
| CRM | 2026-01-31 | TIED | TIED | TIED |
| WMT | 2026-01-31 | TIED | REVIEW `RESTRICTED_CASH_BRIDGE_MISSING` $594,000,000.00 | TIED |
| UBER | 2025-12-31 | TIED | TIED | TIED |
| TSLA | 2025-12-31 | TIED | TIED | TIED |
| META | 2025-12-31 | TIED | TIED | TIED |
| JNJ | 2025-12-28 | TIED | TIED | TIED |
| NOW | 2025-12-31 | TIED | TIED | TIED |
| V | 2026-09-30 | TIED | REVIEW `RESTRICTED_CASH_BRIDGE_INCOMPLETE` $5,552,000,000.00 | TIED |
| AAPL | 2026-09-26 | TIED | TIED | TIED |
| WK | 2025-12-31 | TIED | TIED | TIED |

## Checks

Every USD value becomes a `BigInt` count of cents before any arithmetic. Each check ends as TIED, DRIFT, or REVIEW with a code, and each figure links to its SEC accession and, where one exists, the statement row it came from.

1. The balance sheet check compares total assets with tagged liabilities plus equity, temporary equity, and noncontrolling interest. When a filer tags only the combined `LiabilitiesAndStockholdersEquity` line, the check labels itself a reported total line check, because no separate liabilities total exists to sum.
2. The cash check compares cash flow ending cash with balance sheet cash plus restricted cash. It tries `RestrictedCash`, then `RestrictedCashAndCashEquivalents`, then current plus noncurrent restricted cash, and keeps the first bridge that ties. A gap it cannot close returns REVIEW, because the filer may report restricted cash under a tag or line item the engine does not read.
3. The net income check reads the net income row from the income statement page and the first row of the cash flow statement page. It matches the XBRL concept the cash flow statement starts from, so `ProfitLoss` is compared with `ProfitLoss` when a filer has noncontrolling interest. It falls back to a statement of comprehensive income when the filing has no separate income statement.

The statement parser handles footnote columns, skips discontinued-operations rows, and treats a dash cell as missing, not as zero.

## Period flux

The flux table compares revenue, operating income, net income, operating cash flow, cash, assets, liabilities, and equity. A 10-K is compared with the prior 10-K. A 10-Q is compared with the same quarter a year earlier and with the prior quarter. The engine derives a quarter from year-to-date facts when a filer reports only cumulative figures, checks that fiscal periods line up, and marks a change material when it exceeds the threshold you set. The default threshold is 10%.

## Close fault and adjustment lab

The lab runs four fixed fault scenarios against the selected filing. No language model is called. Each scenario shows the entry an unguarded close process would post and the check that blocks it.

- A duplicate accrual re-books an accrual already in the posted current liabilities balance. Liabilities rise and net income falls by the same amount, so the balance sheet still balances. The accrual rollforward catches it.
- A prior-quarter cutoff carries a 10-Q total assets figure into a later filing.
- A missing fact as zero posts $0.00 for a concept the filing does not report. The finding names that exact concept.
- A one-cent drift adds one cent to balance sheet cash.

The custom reclassification editor moves a USD amount between two non-cash current asset accounts that the filing reports. A preview checks the cutoff, the account list, overlapping taxonomy lines, the signed sum, and whether all three checks tied. It returns an HMAC-SHA256 confirmation token bound to the exact postings, source balances, a random nonce, and an issued idempotency key. Confirming commits the entry to an in-memory ledger and returns `COMMITTED` with a SHA-256 receipt. Sending the same key again returns `REPLAYED_IDEMPOTENT` with the original receipt. Reusing a key for different postings returns `IDEMPOTENCY_CONFLICT`.

The ledger and the HMAC key live in one Worker isolate. Set the `CONFIRMATION_SECRET` Worker secret so tokens verify in every isolate. Without it, each isolate signs with its own random key.

## HTTP routes

| Route | Methods | Returns |
| --- | --- | --- |
| `/` | GET, HEAD | Dashboard for the AAPL 10-K snapshot |
| `/api/tieout?ticker=AAPL&form=10-K&threshold=10&live=0` | GET, HEAD | Schedule, receipt, and reclassifiable accounts as JSON |
| `/api/export?ticker=AAPL&format=json` | GET, HEAD | Review pack as JSON, CSV, or Markdown |
| `/api/perturb` | POST | Fault scenario or reclassification decision |
| `/api/health`, `/api/tickers` | GET, HEAD | Status and the bundled ticker list |

The CSV export has one row per source fact, with `source_amount_cents` and `source_amount_usd` columns. Unknown paths return 404 for every method.

## MCP server

```bash
npm ci
npm run build
node dist/mcp/server.js
```

The server registers four tools.

- `lookup_company_facts` returns the USD facts the engine reads for the recent 10-K and 10-Q filings, with provenance.
- `run_three_statement_tieout` returns the three checks and a schedule receipt.
- `analyze_period_flux` returns the flux comparisons at the threshold you pass.
- `verify_proposed_adjustment` previews, confirms, or replays a reclassification, or runs a fault scenario.

Set `EDGAR_CONFIRMATION_SECRET` to keep tokens valid across server restarts.

```json
{
  "mcpServers": {
    "edgar-tieout": {
      "command": "node",
      "args": ["/path/to/edgar-tieout/dist/mcp/server.js"]
    }
  }
}
```

## Development

```bash
npm ci
npm test
```

`npm test` runs `tsc --noEmit`, builds the Worker and the MCP server, and runs 42 tests. The tests cover the 14 bundled 10-K and 10-Q schedules, statement parsing against saved SEC pages for ORCL, WMT, JNJ, and NOW, live lookup errors with a stubbed `fetch`, the proposal ledger, the Worker routes, and the MCP tools.

`node scripts/live-probe.ts ORCL WMT` runs live checks for any tickers and saves SEC responses under `.cache/sec/`. Add `--offline` to rerun from that cache. `npm run snapshots` refreshes the bundled snapshots. `cf deploy` deploys the Worker.
