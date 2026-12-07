import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { scheduleResult } from '../src/api.ts'
import { loadCompany, LookupError } from '../src/data/companies.ts'
import { factsUrl } from '../src/data/normalize.ts'
import { statementsComplete } from '../src/data/reports.ts'
import { netIncomeCheck } from '../src/engine/financials.ts'
import { toWire } from '../src/engine/money.ts'
import { results } from '../src/web/render.ts'
import { balancedFacts, companyFactsJson, secFixture, stubFetch, type Route } from './sec-stub.ts'

const tickerUrl = 'https://www.sec.gov/files/company_tickers.json'
const accn = '0009999001-26-000001'
const routes: Record<string, Route> = {
  [tickerUrl]: JSON.stringify({
    0: { cik_str: 1341439, ticker: 'ORCL', title: 'Oracle' },
    1: { cik_str: 9999001, ticker: 'TEST', title: 'Test Filer' },
    2: { cik_str: 9999002, ticker: 'NOFACTS', title: 'No Facts' },
    3: { cik_str: 9999003, ticker: 'DOWN', title: 'Down' },
    4: { cik_str: 9999004, ticker: 'MOVED', title: 'Moved' },
    5: { ticker: 'BROKEN' },
  }),
  [factsUrl('0009999001')]: companyFactsJson('0009999001', 'Test Filer', balancedFacts(accn, '2025-12-31', '2025-01-01', '2026-02-15')),
  [factsUrl('0009999002')]: companyFactsJson('0009999002', 'No Facts', {}),
  [factsUrl('0009999003')]: () => new Response('busy', { status: 503 }),
  [factsUrl('0009999004')]: () => new Response(null, { status: 301, headers: { Location: 'https://example.com/' } }),
  [factsUrl('0000789019')]: () => new Response('error', { status: 500 }),
}
const sec = stubFetch(routes)
after(sec.restore)

const status = (code: number, message?: RegExp) => (error: unknown) =>
  error instanceof LookupError && error.status === code && (!message || message.test(error.message))

test('live lookup resolves a ticker, sends SEC headers, and reports live provenance', async () => {
  const company = await loadCompany({ ticker: 'test' }, '10-K', true)
  assert.equal(company.cik, '0009999001')
  assert.equal(company.ticker, 'TEST')
  assert.equal(company.provenance.source, 'live-sec-edgar')
  assert.equal(company.provenance.fallbackReason, undefined)
  assert.deepEqual(company.statements, { [accn]: {} })
  const accept = Object.fromEntries(sec.requests.map(request => [request.url.split('/').at(-1), request.accept]))
  assert.equal(accept['company_tickers.json'], 'application/json')
  assert.equal(accept['CIK0009999001.json'], 'application/json')
  assert.equal(accept['FilingSummary.xml'], 'text/html,application/xml,*/*')
  assert.ok(sec.requests.every(request => request.redirect === 'manual' && /@/.test(request.userAgent ?? '')))
})

test('lookup errors map to 404, 422, and 503 without a snapshot to fall back on', async () => {
  await assert.rejects(loadCompany({ ticker: 'ZZZZ' }, '10-K', true), status(404, /ticker map/))
  await assert.rejects(loadCompany({ ticker: 'BROKEN' }, '10-K', true), status(404))
  await assert.rejects(loadCompany({ cik: '9999005' }, '10-K', true), status(404, /company facts were not found/))
  await assert.rejects(loadCompany({ ticker: 'NOFACTS' }, '10-K', true), status(422, /No USD/))
  await assert.rejects(loadCompany({ ticker: 'TEST' }, '10-Q', true), status(422, /No 10-Q filing/))
  await assert.rejects(loadCompany({ ticker: 'DOWN' }, '10-K', true), status(503, /HTTP 503/))
  await assert.rejects(loadCompany({ ticker: 'MOVED' }, '10-K', true), status(503, /redirect HTTP 301/))
})

test('a flagship falls back to its bundled snapshot and the page shows the reason', async () => {
  const result = await scheduleResult({ ticker: 'MSFT', form: '10-K', live: true, threshold: 10 })
  assert.equal(result.schedule.provenance.source, 'bundled-sec-snapshot')
  assert.equal(result.schedule.provenance.fallbackReason, 'SEC returned HTTP 500.')
  const html = results(toWire(result))
  assert.ok(html.includes('Live evidence unavailable. Showing the bundled SEC snapshot. SEC returned HTTP 500.'))
  assert.ok(html.includes('Bundled SEC snapshot'))
})

test('a failed statement download is retried on the next request instead of cached', async () => {
  const fixture = await secFixture('ORCL')
  const [{ start }] = fixture.raw.operatingCash
  routes[factsUrl(fixture.raw.cik)] = companyFactsJson(fixture.raw.cik, 'Oracle', balancedFacts(fixture.raw.accn, fixture.raw.end, start, fixture.raw.filed))
  for (const [file, body] of Object.entries(fixture.files)) routes[fixture.raw.filingUrl + file] = body
  routes[fixture.raw.filingUrl + 'R8.htm'] = () => new Response('busy', { status: 503 })
  const degraded = await loadCompany({ ticker: 'ORCL' }, '10-K', true)
  assert.deepEqual(degraded.statements[fixture.raw.accn], {})
  routes[fixture.raw.filingUrl + 'R8.htm'] = fixture.files['R8.htm']
  const company = await loadCompany({ ticker: 'ORCL' }, '10-K', true)
  assert.ok(statementsComplete(company.statements[fixture.raw.accn]))
  const filing = company.filings.find(item => item.accn === fixture.raw.accn)!
  assert.equal(netIncomeCheck(company, filing).status, 'TIED')
})
