import test from 'node:test'
import assert from 'node:assert/strict'

const path = new URL('../dist/worker.js', import.meta.url).href
const { default: worker } = await import(path)
const get = (path: string) => worker.fetch(new Request('https://edgar-tieout.test' + path))
const post = (payload: object) => worker.fetch(new Request('https://edgar-tieout.test/api/perturb', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
}))

test('Worker serves the rendered dashboard, local assets, and discovery endpoints', async () => {
  const home = await get('/')
  assert.equal(home.status, 200)
  assert.match(home.headers.get('content-type')!, /text\/html/)
  const body = await home.text()
  for (const text of ['Apple Inc.', 'EDGAR <span>TIE-OUT', 'Three-statement tie-out', 'AI proposal lab', 'Audit review pack', '3/3 tied']) {
    assert.ok(body.includes(text), text)
  }
  for (const asset of ['/assets/app.js', '/assets/app.css']) assert.equal((await get(asset)).status, 200)
  const health = await (await get('/api/health')).json()
  assert.equal(health.status, 'ok')
  assert.equal(health.tickers.length, 7)
  assert.equal((await (await get('/api/tickers')).json()).tickers.find((row: { ticker: string }) => row.ticker === 'WK').cik, '0001445305')
  assert.equal((await get('/missing')).status, 404)
  assert.equal((await get('/api/perturb')).status, 405)
})

test('tie-out route returns the selected quarter, sources and BigInt wire strings', async () => {
  const response = await get('/api/tieout?ticker=WK&form=10-Q&threshold=12.50&live=0')
  assert.equal(response.status, 200)
  const { schedule, receipt } = await response.json()
  assert.equal(schedule.filing.form, '10-Q')
  assert.equal(schedule.flux.thresholdBps, 1250)
  assert.deepEqual(schedule.checks.map((check: { varianceCents: string }) => check.varianceCents), ['0', '0', '0'])
  assert.match(receipt.sha256, /^[a-z0-9]{64}$/)
  for (const query of ['?form=8-K', '?ticker=%2F..', '?threshold=', '?threshold=100.01', '?live=other']) {
    assert.equal((await get('/api/tieout' + query)).status, 400, query)
  }
})

test('perturb route blocks drift and returns identical confirmed read-back on replay', async () => {
  const options = { ticker: 'MSFT', form: '10-K' }
  const blocked = await (await post({ ...options, scenario: 'one_cent_rounding_drift' })).json()
  assert.equal(blocked.status, 'BLOCKED')
  assert.equal(blocked.findings[0].varianceCents, '-1')
  const { confirmationToken, idempotencyKey } = await (await post(options)).json()
  assert.ok(confirmationToken && idempotencyKey)
  const confirmed = { ...options, confirmationToken, idempotencyKey }
  const first = await (await post(confirmed)).json()
  assert.equal(first.status, 'COMMITTED')
  assert.deepEqual(await (await post(confirmed)).json(), first)
  assert.equal((await post({ ...options, scenario: 'unknown' })).status, 400)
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
  assert.match(csv, /"concept","period_start","period_end"/)
  assert.match(csv, /us-gaap:RestrictedCashCurrent/)
  assert.ok(csv.includes(schedule.filing.filingUrl))
  const md = await (await get(route + 'md')).text()
  assert.match(md, /## Three-statement tie-out/)
  assert.match(md, /\| Cash flow to balance sheet \|.*\$0\.00 \| TIED \|/)
  assert.ok(md.includes(schedule.filing.filingUrl))
  assert.ok(md.includes(receipt.sha256))
  assert.equal((await get(route + 'pdf')).status, 400)
})
