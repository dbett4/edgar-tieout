import { flagships } from '../data/flagships.ts'
import type { ScheduleResult } from '../api.ts'
import type { FactPoint, Figure, FluxComparison, FluxRow } from '../engine/domain.ts'
import { absolute, formatUsd, type Wire } from '../engine/money.ts'

export type View = Wire<ScheduleResult>
const htmlEntities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const h = (value: string | number = '') => String(value).replace(/[&<>"']/g, char => htmlEntities[char])
export const price = (cents?: string) => cents === undefined ? 'Unavailable' : formatUsd(BigInt(cents))
const period = (start: string | undefined, end: string) => start ? `${start} to ${end}` : end
const sourceName = (source: View['schedule']['provenance']['source']) =>
  source === 'live-sec-edgar' ? 'Live SEC EDGAR' : 'Bundled SEC snapshot'
const localName = (concept: string) => concept.replace(/^us-gaap:/, '')

function percent(delta?: string): string {
  if (delta === undefined) return '—'
  const bps = BigInt(delta)
  const magnitude = absolute(bps)
  return `${bps < 0n ? '−' : bps > 0n ? '+' : ''}${magnitude / 100n}.${(magnitude % 100n).toString().padStart(2, '0')}%`
}

function source(point: Wire<FactPoint>): string {
  return `<div class="source-row">
    <code>${h(point.concept)}</code>
    <span class="muted mono">${h(period(point.start, point.end))}</span>
    <a href="${h(point.filingUrl)}" target="_blank" rel="noopener">${h(point.accn)}</a>
    ${point.reportUrl ? `<a href="${h(point.reportUrl)}" target="_blank" rel="noopener">Statement row</a>` : ''}
    <strong>${price(point.cents)}</strong>
  </div>`
}

function evidence(figure: Wire<Figure> | undefined, label: string): string {
  if (!figure) return `<div class="evidence"><h3>${h(label)}</h3><p class="muted">Evidence unavailable</p></div>`
  return `<div class="evidence">
    <div class="evidence-title"><h3>${h(figure.label)}</h3><strong class="mono">${price(figure.cents)}</strong></div>
    ${figure.method ? `<p class="muted">${h(figure.method)}</p>` : ''}
    ${figure.sources.map(source).join('')}
  </div>`
}

function fluxValue(figure?: Wire<Figure>): string {
  if (!figure) return '<span class="muted">—</span>'
  return `<strong>${price(figure.cents)}</strong><small>${h(period(figure.start, figure.end))}</small>
    ${figure.sources.map(point => `<a href="${h(point.filingUrl)}" target="_blank" rel="noopener" title="${h(point.concept)} · ${h(point.end)}">${h(point.accn)}</a>`).join(' ')}
    ${figure.method ? `<small class="method">${h(figure.method)}</small>` : ''}`
}

function fluxRow(row: Wire<FluxRow>): string {
  const status = { ALIGNED: 'Aligned', EVIDENCE_MISSING: 'Evidence missing', CUTOFF_MISMATCH: 'Cutoff mismatch' }[row.cutoff]
  return `<tr>
    <th scope="row">${h(row.metric)}</th>
    <td data-col="Current">${fluxValue(row.current)}</td><td data-col="Prior">${fluxValue(row.prior)}</td>
    <td data-col="Change"><strong>${row.deltaCents === undefined ? '—' : price(row.deltaCents)}</strong><small>${percent(row.deltaBps)}</small></td>
    <td data-col="Cutoff"><span class="state ${row.cutoff === 'ALIGNED' ? 'pass' : 'warn'}">${status}</span>${row.material ? '<small class="material">Material</small>' : ''}</td>
  </tr>`
}

function fluxTable(comparison: Wire<FluxComparison>, index: number): string {
  return `<details class="flux-group" ${index === 0 ? 'open' : ''}>
    <summary><span>${h(comparison.basis)}</span><span class="muted">${comparison.priorFiling ? h('Prior period ended ' + comparison.priorFiling.end) : 'Prior filing unavailable'}</span><span class="indicator" aria-hidden="true"></span></summary>
    <table aria-label="${h(comparison.basis)} period comparison"><thead><tr>
      <th scope="col">Metric</th><th scope="col">Current</th><th scope="col">Prior</th><th scope="col">Change</th><th scope="col">Cutoff</th>
    </tr></thead><tbody>${comparison.rows.map(fluxRow).join('')}</tbody></table>
  </details>`
}

export function results(view: View): string {
  const { schedule, receipt } = view
  const { company, provenance, filing, checks, flux } = schedule
  const tied = checks.filter(check => check.status === 'TIED').length
  const drift = checks.some(check => check.status === 'DRIFT')
  const variances = checks.flatMap(check => check.varianceCents === undefined ? [] : [absolute(BigInt(check.varianceCents))])
  const maxVariance = variances.length === checks.length ? variances.reduce((max, cents) => cents > max ? cents : max, 0n) : undefined
  return `<div class="company">
    <div><div class="company-context"><strong>${h(company.ticker ?? 'CIK ' + company.cik)}</strong><span>${h(filing.form)} · ${h(filing.fp ?? '')}${filing.fy ? ' ' + h(filing.fy) : ''}</span></div>
    <h1>${h(company.entityName)}</h1></div>
    <a class="filing-jump" href="${h(filing.filingUrl)}" target="_blank" rel="noopener">Open SEC filing <span aria-hidden="true">↗</span></a>
  </div>
  <dl class="kpis" aria-label="Executive tie-out summary">
    <div><dt>Tie-out verdict</dt><dd class="verdict ${tied === 3 ? 'pass' : 'warn'}">${tied === 3 ? '3/3 tied' : drift ? 'Drift detected' : 'Review required'}</dd></div>
    <div><dt>Max check variance</dt><dd>${maxVariance === undefined ? 'Incomplete' : formatUsd(maxVariance)}</dd></div>
    <div><dt>Period end</dt><dd>${h(filing.end)}</dd><small>${h(filing.form)} · Filed ${h(filing.filed)}</small></div>
    <div><dt>SEC accession</dt><dd><a href="${h(filing.filingUrl)}" target="_blank" rel="noopener">${h(filing.accn)}</a></dd></div>
    <div><dt>Data source</dt><dd class="source-label"><a href="${h(provenance.sourceUrl)}" target="_blank" rel="noopener">${sourceName(provenance.source)}</a></dd>
      <small><time datetime="${h(provenance.fetchedAt)}">${h(provenance.fetchedAt.replace('T', ' ').slice(0, 16))} UTC</time></small></div>
  </dl>
  ${provenance.fallbackReason ? `<p class="fallback" role="status">Live evidence unavailable. Showing the bundled SEC snapshot. ${h(provenance.fallbackReason)}</p>` : ''}
  <section aria-labelledby="ledger-title">
    <header class="section-head"><h2 id="ledger-title">Three-statement tie-out</h2><span class="kicker">${tied} / 3 checks tied</span></header>
    <div class="ledger">
      <div class="ledger-header mono"><span>Check</span><span>Variance</span><span>Verdict</span><span></span></div>
      ${checks.map(check => `<details class="check">
        <summary><span>${h(check.label)}</span><strong class="mono">${price(check.varianceCents)}</strong>
        <span class="state ${check.status === 'TIED' ? 'pass' : 'warn'}">${check.status}</span><span class="indicator" aria-hidden="true"></span></summary>
        <div class="check-body"><p>${h(check.note)}</p><div class="evidence-grid">
          ${evidence(check.lhs, 'Left side')}${evidence(check.rhs, 'Right side')}${check.crossCheck ? evidence(check.crossCheck, 'Cross-check') : ''}
        </div></div>
      </details>`).join('')}
    </div>
  </section>
  <section aria-labelledby="flux-title">
    <header class="section-head"><h2 id="flux-title">Period flux &amp; cutoff</h2>
      <form id="threshold-form" class="threshold"><label for="threshold">Materiality %</label>
        <input id="threshold" name="threshold" type="number" min="0" max="100" step="0.01" required value="${flux.thresholdBps / 100}">
        <button type="submit">Apply</button>
      </form></header>
    ${flux.comparisons.map(fluxTable).join('')}
  </section>
  <div class="schedule-receipt mono"><span>Schedule SHA-256</span><code>${h(receipt.sha256)}</code></div>`
}

export function reclassEditor(view: View): string {
  const accounts = view.reclassAccounts
  if (accounts.length < 2) return '<p class="muted">This filing reports fewer than two reclassifiable current asset accounts.</p>'
  const options = (selected: number) => accounts.map((account, index) =>
    `<option value="${h(account.concept)}"${index === selected ? ' selected' : ''}>${h(localName(account.concept))} · ${price(account.cents)}</option>`).join('')
  const { accn, end } = view.schedule.filing
  return `<form id="reclass-form" class="reclass" data-accn="${h(accn)}" data-end="${h(end)}">
    <h3>Custom balanced reclassification</h3>
    <label>From account<select name="source">${options(0)}</select></label>
    <label>To account<select name="target">${options(1)}</select></label>
    <label>Amount in USD<input name="amount" inputmode="decimal" autocomplete="off" required value="$250,000.00"></label>
    <button type="submit" class="accent">Preview reclassification</button>
  </form>`
}

export function page(view: View): string {
  return `<!doctype html>
<html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Reconcile public SEC filings, compare fiscal periods, and verify close adjustments to the cent.">
  <title>EDGAR Tie-Out</title>
  <link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@75..100,400..800&family=DM+Mono:wght@400;500&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/app.css"><script src="/assets/app.js" defer></script>
</head><body>
  <a class="skip" href="#main">Skip to filing</a>
  <header class="mast"><div class="shell mast-inner">
    <a class="mark" href="/">EDGAR <span>TIE-OUT</span></a>
    <nav aria-label="Project links"><a href="https://davebettner.com">Dave Bettner</a><a href="https://github.com/dbett4/edgar-tieout">GitHub <span aria-hidden="true">↗</span></a></nav>
  </div></header>
  <main class="shell" id="main">
    <div class="controls">
      <div class="tickers" role="group" aria-label="Flagship companies">
        ${flagships.map(({ ticker, name }) => `<button type="button" aria-pressed="${ticker === 'AAPL'}" data-ticker="${ticker}" title="${name}">${ticker}</button>`).join('')}
      </div>
      <form id="lookup">
        <label class="search" for="ticker"><span class="sr-only">US public ticker</span><input id="ticker" name="ticker" placeholder="Search US ticker" maxlength="16" required value="AAPL" autocomplete="off" spellcheck="false"></label>
        <button type="submit" class="lookup-button">Look up</button>
        <label for="form" class="sr-only">Filing period</label>
        <select id="form" name="form"><option value="10-K">10-K Annual</option><option value="10-Q">10-Q Quarterly</option></select>
        <label class="live"><input type="checkbox" id="live"> Live SEC refresh</label>
      </form>
    </div>
    <p id="notice" class="notice" role="status" aria-live="polite" hidden></p>
    <div id="results">${results(view)}</div>
    <section aria-labelledby="lab-title" id="proposal-lab">
      <header class="section-head"><h2 id="lab-title">Close fault &amp; adjustment lab</h2></header>
      <p class="muted lab-intro">Each fault button runs a fixed scenario against this filing's SEC figures. No language model is called. The reclassification editor posts a balanced entry through the same verification contract.</p>
      <div class="lab-buttons" role="group" aria-label="Close fault scenarios">
        <button type="button" data-scenario="duplicate_accrual_addback">Duplicate accrual</button>
        <button type="button" data-scenario="prior_quarter_cutoff_mismatch">Prior-quarter cutoff</button>
        <button type="button" data-scenario="null_coerced_to_zero">Missing fact as zero</button>
        <button type="button" data-scenario="one_cent_rounding_drift">One-cent drift</button>
      </div>
      <div id="reclass-editor">${reclassEditor(view)}</div>
      <div id="proposal-result" class="lab-result" aria-live="polite"><p class="muted">Run a fault scenario or preview a reclassification for this filing.</p></div>
    </section>
    <section class="export" aria-labelledby="export-title">
      <h2 id="export-title">Audit review pack</h2><div role="group" aria-label="Download audit review pack">
        <a class="button" data-export="json" href="/api/export?ticker=AAPL&amp;format=json">JSON</a>
        <a class="button" data-export="csv" href="/api/export?ticker=AAPL&amp;format=csv">CSV</a>
        <a class="button" data-export="md" href="/api/export?ticker=AAPL&amp;format=md">Markdown</a>
      </div>
    </section>
  </main>
  <footer class="shell footer"><a href="/api/tieout?ticker=AAPL">Schedule API</a><a href="/api/tickers">Ticker index</a><a href="https://www.sec.gov/search-filings/edgar-application-programming-interfaces">SEC EDGAR API <span aria-hidden="true">↗</span></a></footer>
</body></html>`
}
