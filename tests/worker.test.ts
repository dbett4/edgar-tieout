import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { factsUrl } from '../src/data/normalize.ts'
import { balancedFacts, companyFactsJson, stubFetch } from './sec-stub.ts'

const path = new URL('../dist/worker.js', import.meta.url).href
const { default: worker } = await import(path)
const origin = 'https://edgar-tieout.test'
const call = (path: string, init?: RequestInit): Promise<Response> => worker.fetch(new Request(origin + path, init))
const get = (path: string) => call(path)
const post = (payload: object) => call('/api/perturb', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
})

const sec = stubFetch({
  'https://www.sec.gov/files/company_tickers.json': JSON.stringify({ 0: { cik_str: 9999001, ticker: 'TEST', title: 'Test Filer' } }),
  [factsUrl('0009999001')]: companyFactsJson('0009999001', 'Test Filer', balancedFacts('0009999001-26-000001', '2025-12-31', '2025-01-01', '2026-02-15')),
  [factsUrl('0000320193')]: () => new Response('error', { status: 500 }),
})
after(sec.restore)

test('Worker serves the rendered dashboard, local assets, and discovery endpoints', async () => {
  const home = await get('/')
  assert.equal(home.status, 200)
  assert.match(home.headers.get('content-type')!, /text\/html/)
  const body = await home.text()
  for (const text of ['Apple Inc.', 'EDGAR <span>TIE-OUT', 'Three-statement tie-out', 'Close fault &amp; adjustment lab',
    'Custom balanced reclassification', 'value="$250,000.00"', 'Audit review pack', '3/3 tied', '3 / 3 checks tied',
    'Max check variance', 'Bundled SEC snapshot']) {
    assert.ok(body.includes(text), text)
  }
  for (const text of ['AI proposal lab', 'LLM', 'controls tied', 'Verified SEC snapshot', 'Exact penny variance']) {
    assert.ok(!body.includes(text), text)
  }
  for (const asset of ['/assets/app.js', '/assets/app.css']) assert.equal((await get(asset)).status, 200)
  const health = await (await get('/api/health')).json()
  assert.equal(health.status, 'ok')
  assert.equal(health.tickers.length, 7)
  assert.equal((await (await get('/api/tickers')).json()).tickers.find((row: { ticker: string }) => row.ticker === 'WK').cik, '0001445305')
})

test('HTTP methods: HEAD works, unknown paths are 404 for every method, and wrong methods are 405', async () => {
  for (const route of ['/', '/api/health', '/api/tieout?ticker=WK']) {
    const head = await call(route, { method: 'HEAD' })
    assert.equal(head.status, 200, route)
    assert.equal(await head.text(), '')
    assert.match(head.headers.get('content-type')!, /text\/html|application\/json/)
  }
  assert.equal((await get('/missing')).status, 404)
  assert.equal((await call('/missing', { method: 'POST', body: '{}' })).status, 404)
  assert.equal((await call('/api/missing', { method: 'HEAD' })).status, 404)
  const wrong = await call('/', { method: 'PUT', body: '{}' })
  assert.deepEqual([wrong.status, wrong.headers.get('allow')], [405, 'GET, HEAD'])
  const perturb = await get('/api/perturb')
  assert.deepEqual([perturb.status, perturb.headers.get('allow')], [405, 'POST'])
})

test('tie-out route returns the selected quarter, sources and BigInt wire strings', async () => {
  const response = await get('/api/tieout?ticker=WK&form=10-Q&threshold=12.50&live=0')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), null)
  const { schedule, receipt, reclassAccounts } = await response.json()
  assert.equal(schedule.filing.form, '10-Q')
  assert.equal(schedule.flux.thresholdBps, 1250)
  assert.deepEqual(schedule.checks.map((check: { varianceCents: string }) => check.varianceCents), ['0', '0', '0'])
  assert.match(receipt.sha256, /^[a-z0-9]{64}$/)
  assert.ok(reclassAccounts.length >= 2)
  for (const query of ['?form=8-K', '?ticker=%2F..', '?threshold=', '?threshold=100.01', '?live=other']) {
    assert.equal((await get('/api/tieout' + query)).status, 400, query)
  }
})

test('live responses are edge cacheable and snapshot fallbacks are not', async () => {
  const live = await get('/api/tieout?ticker=TEST&live=1')
  assert.equal(live.status, 200)
  assert.equal(live.headers.get('cache-control'), 'public, max-age=300, s-maxage=600')
  assert.equal((await live.json()).schedule.provenance.source, 'live-sec-edgar')
  const fallback = await get('/api/tieout?ticker=AAPL&live=1')
  assert.equal(fallback.headers.get('cache-control'), null)
  assert.equal((await fallback.json()).schedule.provenance.fallbackReason, 'SEC returned HTTP 500.')
})

test('perturb route blocks drift, commits once, replays idempotently, and rejects bad bodies', async () => {
  const options = { ticker: 'MSFT', form: '10-K' }
  const blocked = await (await post({ ...options, scenario: 'one_cent_rounding_drift' })).json()
  assert.equal(blocked.status, 'BLOCKED')
  assert.equal(blocked.findings[0].varianceCents, '-1')
  const { confirmationToken, idempotencyKey } = await (await post(options)).json()
  assert.ok(confirmationToken && idempotencyKey)
  const confirmed = { ...options, confirmationToken, idempotencyKey }
  const first = await (await post(confirmed)).json()
  assert.equal(first.status, 'COMMITTED')
  const replay = await (await post(confirmed)).json()
  assert.equal(replay.status, 'REPLAYED_IDEMPOTENT')
  assert.deepEqual(replay.receipt, first.receipt)
  assert.equal((await post({ ...options, scenario: 'unknown' })).status, 400)
  const invalid = await call('/api/perturb', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"ticker":' })
  assert.deepEqual([invalid.status, (await invalid.json()).error], [400, 'Invalid JSON request.'])
  const huge = await call('/api/perturb', { method: 'POST', body: JSON.stringify({ ticker: 'MSFT', pad: 'x'.repeat(17000) }) })
  assert.equal(huge.status, 413)
})

test('the reclassification editor payload previews, confirms, and replays a $250,000.00 entry', async () => {
  const selection = { ticker: 'AAPL', form: '10-K', live: false, threshold: 10 }
  const { schedule, reclassAccounts } = await (await get('/api/tieout?ticker=AAPL&form=10-K')).json()
  const [source, target] = reclassAccounts.map((account: { concept: string }) => account.concept)
  const posting = (concept: string, deltaCents: string) => ({ concept, accn: schedule.filing.accn, end: schedule.filing.end, deltaCents })
  const postings = [posting(source, '-25000000'), posting(target, '25000000')]
  const preview = await (await post({ ...selection, postings })).json()
  assert.equal(preview.status, 'AWAITING_CONFIRMATION')
  assert.deepEqual(preview.lines.map((line: { deltaCents: string }) => line.deltaCents).toSorted(), ['-25000000', '25000000'])
  const confirm = { ...selection, postings, confirmationToken: preview.confirmationToken, idempotencyKey: preview.idempotencyKey }
  assert.equal((await (await post(confirm)).json()).status, 'COMMITTED')
  assert.equal((await (await post(confirm)).json()).status, 'REPLAYED_IDEMPOTENT')
})

test('JSON, CSV and Markdown exports contain review evidence for the selected filing', async () => {
  const route = '/api/export?ticker=NET&form=10-Q&format='
  const download = await get(route + 'json')
  assert.match(download.headers.get('content-disposition')!, /NET-10-Q-.*\.json/)
  const { schedule, receipt } = await download.json()
  assert.equal(schedule.company.ticker, 'NET')
  assert.equal(schedule.filing.form, '10-Q')
  assert.match(receipt.sha256, /^[a-z0-9]{64}$/)
  const csv = await (await get(route + 'csv')).text()
  const [header, ...rows] = csv.trim().split('\r\n')
  assert.match(header, /"concept","period_start","period_end"/)
  assert.match(header, /"source_amount_cents","source_amount_usd","figure_amount_cents"/)
  const restricted = rows.find(row => row.includes('us-gaap:RestrictedCashCurrent'))!
  assert.match(restricted, /"\d+","\$[\d,]+\.\d{2}"/)
  assert.ok(csv.includes(schedule.filing.filingUrl))
  const md = await (await get(route + 'md')).text()
  assert.match(md, /## Three-statement tie-out/)
  assert.match(md, /\| Cash flow to balance sheet \|.*\$0\.00 \| TIED \|/)
  assert.ok(md.includes(schedule.filing.filingUrl))
  assert.ok(md.includes(receipt.sha256))
  assert.equal((await get(route + 'pdf')).status, 400)
})
