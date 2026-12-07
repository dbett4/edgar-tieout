# EDGAR Tie-Out

Live SEC EDGAR XBRL three-statement tie-out engine, period flux and cutoff verifier, AI close-proposal perturbation lab, and stdio MCP server.

Live web app: [edgar-tieout.dbett4.workers.dev](https://edgar-tieout.dbett4.workers.dev)

## Verified public SEC filings

Bundled snapshots capture normalized `us-gaap` XBRL facts directly from `data.sec.gov/api/xbrl/companyfacts/` for seven public filers (both 10-K and 10-Q), and the app also looks up any U.S. public ticker live via SEC EDGAR with compliant `User-Agent` headers and polite snapshot fallback.

| Ticker | Filer | Latest 10-K period end | SEC accession | Total assets | Three-statement verdict | Variance |
| --- | --- | --- | --- | --- | --- | --- |
| `AAPL` | Apple Inc. | 2026-09-26 | `0000320193-26-000026` | $404,548,000,000.00 | 3/3 TIED | $0.00 |
| `MSFT` | Microsoft Corp | 2026-06-30 | `0001193125-26-323660` | $758,376,000,000.00 | 3/3 TIED | $0.00 |
| `NVDA` | NVIDIA Corp | 2026-01-25 | `0001045810-26-000021` | $206,803,000,000.00 | 3/3 TIED | $0.00 |
| `WK` | Workiva Inc | 2025-12-31 | `0001445305-26-000016` | $1,493,571,000.00 | 3/3 TIED | $0.00 |
| `INTU` | Intuit Inc. | 2026-07-31 | `0000896878-26-000037` | $36,786,000,000.00 | 3/3 TIED | $0.00 |
| `NET` | Cloudflare, Inc. | 2025-12-31 | `0001477333-26-000016` | $6,036,256,000.00 | 3/3 TIED | $0.00 |
| `DDOG` | Datadog, Inc. | 2025-12-31 | `0001628280-26-008819` | $6,643,844,000.00 | 3/3 TIED | $0.00 |

## What the engine verifies

1. **Exact integer-cent BigInt accounting.** All USD XBRL values parse into `BigInt` cents before any arithmetic, avoiding IEEE-754 floating-point drift.
2. **Three-statement reconciliation with `us-gaap:*` provenance.**
   - **Balance Sheet Identity:** `Assets == Liabilities + StockholdersEquity` (resolving real taxonomy variations including `LiabilitiesAndStockholdersEquity`, mezzanine/temporary equity, and noncontrolling interests).
   - **Cash Flow to Balance Sheet:** Reconciles ending cash and cash equivalents (plus restricted cash where disclosed) between the Statement of Cash Flows and Balance Sheet.
   - **Net Income Cross-Statement:** Verifies Income Statement `NetIncomeLoss` matches Operating Cash Flow starting `NetIncomeLoss` across identical period start and end dates.
3. **Period-over-period flux and cutoff audit.** Compares YoY 10-K and quarterly 10-Q figures across revenue, operating income, net income, operating cash flow, cash, assets, liabilities, and equity. Flags material changes above a configurable percentage threshold (default 10%), checks fiscal cutoff alignment, and cites clickable SEC accession URLs for every figure.
4. **AI proposal perturbation lab.** Injects four common close-agent failure modes onto the selected company's real SEC numbers (`duplicate_accrual_addback`, `prior_quarter_cutoff_mismatch`, `null_coerced_to_zero`, `one_cent_rounding_drift`) and compares an unguarded LLM close memo against the deterministic verification contract. Valid balanced adjustments require an explicit confirmation token and idempotency key and return an identical SHA-256 read-back receipt on replay.
5. **Exportable audit review pack.** Downloads the full tie-out schedule, flux table, and provenance links in JSON, CSV, or Markdown (`/api/export?ticker=AAPL&format=json|csv|md`).

## Architecture

- `src/engine/` — Pure TypeScript BigInt cent math, XBRL concept resolvers, three-statement tie-out checks, flux/cutoff analyzer, and deterministic proposal verification contract.
- `src/data/` — SEC EDGAR ticker map and company-facts client (`User-Agent` compliant), normalization pipeline, and compact verified snapshots (`scripts/fetch-snapshots.mjs`).
- `src/worker.ts` and `src/web/` — Cloudflare Worker HTTP routes (`/`, `/api/health`, `/api/tickers`, `/api/tieout`, `/api/perturb`, `/api/export`) and editorial HTML/CSS/JS frontend.
- `mcp/server.ts` — Stdio MCP server exposing four tools backed by the same deterministic engine.

## MCP server

Build and run the stdio MCP server locally:

```bash
npm ci
npm run build
node dist/mcp/server.js
```

Registered tools:
- `lookup_company_facts` — Read normalized USD XBRL facts and SEC provenance by ticker or CIK.
- `run_three_statement_tieout` — Execute Balance Sheet, Cash Flow to Balance Sheet, and Net Income tie-out checks in integer cents.
- `analyze_period_flux` — Compute YoY/QoQ period variances with configurable materiality threshold and fiscal cutoff checks.
- `verify_proposed_adjustment` — Test a proposed adjustment or fault scenario against the verification contract with caller-confirmed token and idempotent read-back receipt.

Example MCP client entry:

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

## Development and testing

```bash
npm ci
npm test
```

`npm test` runs `tsc --noEmit`, builds both the Cloudflare Worker (`dist/worker.js`) and MCP server (`dist/mcp/server.js`), and runs 24 unit and integration tests covering all 14 flagship 10-K/10-Q tie-outs, flux/cutoff checks, all four AI proposal fault modes, idempotent balanced-adjustment replay, Worker HTTP routes, exports, and stdio MCP tool calls.

Refresh snapshots from live SEC EDGAR:

```bash
npm run snapshots
```

Deploy to Cloudflare Workers:

```bash
cf deploy
```
