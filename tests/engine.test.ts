import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCompany } from '../src/data/companies.ts'
import { flagships } from '../src/data/flagships.ts'
import { exactSecJson, requestedFiling } from '../src/data/normalize.ts'
import { forms, type Concept } from '../src/engine/domain.ts'
import { analyzeFlux } from '../src/engine/flux.ts'
import { balanceCheck, cashCheck, netIncomeCheck } from '../src/engine/financials.ts'
import { formatUsd, toCents } from '../src/engine/money.ts'
import { samplePostings } from '../src/engine/proposal.ts'
import { buildSchedule, scheduleReceipt } from '../src/engine/tieout.ts'

test('USD parsing and rendering preserve cents, signs, wide integers, and exponents', () => {
  assert.equal(toCents('90071992547409931234.56'), 9007199254740993123456n)
  assert.equal(toCents('-2.5e4'), -2500000n)
  assert.equal(toCents('1e-2'), 1n)
  assert.equal(toCents('-0.00'), 0n)
  assert.throws(() => toCents('10.001'), /fractional cents/)
  assert.throws(() => toCents('not a number'), /Invalid USD/)
  assert.equal(formatUsd(-1n), '-$0.01')
  assert.equal(formatUsd(100000000000000001n), '$1,000,000,000,000,000.01')
  assert.deepEqual(exactSecJson('{"val":90071992547409931234.56,"fy":2026}'), { val: '90071992547409931234.56', fy: 2026 })
})

const filingUrl = /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/\d{18}\/$/

for (const { ticker, cik } of flagships) {
  for (const form of forms) {
    test(`${ticker} ${form} ties three statements and aligns every flux row`, async () => {
      const company = await loadCompany({ ticker }, form, false)
      assert.equal(company.cik, cik)
      assert.equal(company.provenance.source, 'bundled-sec-snapshot')
      assert.equal(company.provenance.sourceUrl, `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`)
      assert.ok(Number.isFinite(Date.parse(company.provenance.fetchedAt)))
      const filing = requestedFiling(company, form)
      assert.match(filing.filingUrl, filingUrl)
      const schedule = buildSchedule(company, filing, 1000)
      assert.deepEqual(schedule.checks.map(check => [check.status, check.varianceCents]), [
        ['TIED', 0n], ['TIED', 0n], ['TIED', 0n],
      ])
      const [balance, cash, net] = schedule.checks
      assert.equal(balance.lhs!.cents, balance.rhs!.sources.reduce((sum, point) => sum + point.cents, 0n))
      assert.ok(balance.rhs!.sources.some(point => point.concept === 'us-gaap:Liabilities'))
      assert.ok(balance.rhs!.sources.some(point => point.concept.startsWith('us-gaap:StockholdersEquity')))
      assert.match(cash.lhs!.sources[0].reportUrl!, /\/R\d+\.htm$/)
      assert.equal(net.lhs!.start, net.rhs!.start)
      assert.equal(net.lhs!.end, net.rhs!.end)
      assert.notEqual(net.lhs!.sources[0].reportUrl, net.rhs!.sources[0].reportUrl)
      if (ticker === 'DDOG') assert.equal(net.rhs!.sources[0].concept, 'us-gaap:ProfitLoss')
      if (['NET', 'INTU', 'WK'].includes(ticker)) {
        assert.ok(cash.rhs!.sources.some(point => point.concept.startsWith('us-gaap:RestrictedCash')))
      }
      for (const comparison of schedule.flux.comparisons) {
        assert.equal(comparison.rows.length, 8)
        for (const row of comparison.rows) {
          assert.equal(row.cutoff, 'ALIGNED', row.metric)
          assert.equal(row.deltaCents, row.current!.cents - row.prior!.cents)
          for (const evidence of [...row.current!.sources, ...row.prior!.sources]) assert.match(evidence.filingUrl, filingUrl)
        }
      }
      assert.equal(samplePostings(company, filing).length, 2)
      assert.match((await scheduleReceipt(schedule)).sha256, /^[a-f0-9]{64}$/)
    })
  }
}

test('flux uses the exact materiality cutoff and validates adjacent fiscal periods', async () => {
  const company = await loadCompany({ ticker: 'AAPL' }, '10-Q', false)
  const filing = requestedFiling(company, '10-Q')
  const [, qoq] = analyzeFlux(company, filing, 0)
  const flow = qoq.rows.find(row => row.metric === 'Operating cash flow')!
  assert.equal(flow.cutoff, 'ALIGNED')
  assert.equal(flow.current!.sources.length, 2)
  assert.notEqual(flow.current!.sources[0].accn, flow.current!.sources[1].accn)
  assert.equal(flow.material, true)
  const [yoy] = analyzeFlux(company, filing, 10000)
  assert.equal(yoy.rows.find(row => row.metric === 'Revenue')!.material, false)
  const wrongPeriod = { ...company, filings: company.filings.map(item => item.accn === qoq.priorFiling!.accn ? { ...item, fp: 'Q1' as const } : item) }
  assert.equal(analyzeFlux(wrongPeriod, filing, 1000)[1].rows.find(row => row.metric === 'Assets')!.cutoff, 'CUTOFF_MISMATCH')
})

test('missing or mismatched filing facts keep controls out of TIED status', async () => {
  const company = await loadCompany({ ticker: 'NET' }, '10-K', false)
  const filing = requestedFiling(company, '10-K')
  const incomplete = { ...company, facts: company.facts.filter(point => !point.concept.startsWith('us-gaap:RestrictedCash')) }
  assert.equal(cashCheck(incomplete, filing).code, 'RESTRICTED_CASH_BRIDGE_MISSING')
  const statements = structuredClone(company.statements)
  delete statements[filing.accn].cashFlowNet
  assert.equal(netIncomeCheck({ ...company, statements }, filing).status, 'REVIEW')
  const real = company.statements[filing.accn].cashFlowNet!
  statements[filing.accn].cashFlowNet = { ...real, val: '-102267000.01' }
  assert.equal(netIncomeCheck({ ...company, statements }, filing).varianceCents, 1n)
  const noComponents = { ...company, facts: company.facts.filter(point => point.concept !== 'us-gaap:Liabilities') }
  assert.equal(balanceCheck(noComponents, filing).rhs!.sources[0].concept, 'us-gaap:LiabilitiesAndStockholdersEquity')
})

test('restricted cash bridges search supported tags before blaming the filer', async () => {
  const company = await loadCompany({ ticker: 'NET' }, '10-K', false)
  const filing = requestedFiling(company, '10-K')
  const restricted = company.facts.filter(point => point.concept.startsWith('us-gaap:RestrictedCash') && point.accn === filing.accn && point.end === filing.end && !point.start)
  const current = restricted.find(point => point.concept === 'us-gaap:RestrictedCashCurrent')!
  const noncurrent = restricted.find(point => point.concept === 'us-gaap:RestrictedCashNoncurrent')!
  const others = company.facts.filter(point => !restricted.includes(point))
  const total = (concept: Concept, delta = 0n) => ({ ...current, concept, cents: current.cents + noncurrent.cents + delta })

  const split = cashCheck({ ...company, facts: [...others, { ...current, concept: 'us-gaap:RestrictedCashAndCashEquivalentsAtCarryingValue' }, noncurrent] }, filing)
  assert.equal(split.status, 'TIED')
  assert.ok(split.rhs!.sources.some(point => point.concept === 'us-gaap:RestrictedCashAndCashEquivalentsAtCarryingValue'))

  const both = [...others, total('us-gaap:RestrictedCash'), total('us-gaap:RestrictedCashAndCashEquivalents', 500n)]
  assert.deepEqual(cashCheck({ ...company, facts: both }, filing).rhs!.sources.map(point => point.concept).slice(1), ['us-gaap:RestrictedCash'])
  const swapped = [...others, total('us-gaap:RestrictedCash', 500n), total('us-gaap:RestrictedCashAndCashEquivalents')]
  assert.equal(cashCheck({ ...company, facts: swapped }, filing).status, 'TIED')

  const short = cashCheck({ ...company, facts: [...others, total('us-gaap:RestrictedCash', -100n)] }, filing)
  assert.deepEqual([short.status, short.code, short.varianceCents], ['REVIEW', 'RESTRICTED_CASH_BRIDGE_INCOMPLETE', 100n])
})

test('net income from different XBRL concepts needs review, and reported-total checks say so', async () => {
  const company = await loadCompany({ ticker: 'DDOG' }, '10-K', false)
  const filing = requestedFiling(company, '10-K')
  const statements = structuredClone(company.statements)
  const flow = statements[filing.accn].cashFlowNet!
  statements[filing.accn].incomeNet = { ...flow, concept: 'us-gaap:NetIncomeLoss', val: '1e6', file: 'R4.htm' }
  const mixed = netIncomeCheck({ ...company, statements }, filing)
  assert.deepEqual([mixed.status, mixed.code], ['REVIEW', 'NET_INCOME_CONCEPT_MISMATCH'])
  const totalOnly = { ...company, facts: company.facts.filter(point => point.concept !== 'us-gaap:Liabilities') }
  const check = balanceCheck(totalOnly, filing)
  assert.equal(check.status, 'TIED')
  assert.equal(check.rhs!.method, 'Reported total line check (separate Liabilities total not tagged)')
})
