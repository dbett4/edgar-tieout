import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCompany } from '../src/data/companies.ts'
import { flagships } from '../src/data/flagships.ts'
import { exactSecJson, requestedFiling } from '../src/data/normalize.ts'
import { forms } from '../src/engine/domain.ts'
import { analyzeFlux } from '../src/engine/flux.ts'
import { balanceCheck, cashCheck, netIncomeCheck } from '../src/engine/financials.ts'
import { formatUsd, toCents } from '../src/engine/money.ts'
import { samplePostings, scenarios, verifyProposal } from '../src/engine/proposal.ts'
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
      assert.equal(company.provenance.source, 'verified-sec-snapshot')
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

test('the four proposal faults are blocked with cent, source, and cutoff evidence', async () => {
  const company = await loadCompany({ ticker: 'NET' }, '10-K', false)
  const filing = requestedFiling(company, '10-K')
  const schedule = buildSchedule(company, filing, 1000)
  const all = await Promise.all(scenarios.map(scenario => verifyProposal(company, schedule, { scenario })))
  assert.deepEqual(all.map(fault => fault.code), [
    'DUPLICATE_ACCRUAL_ADDBACK', 'CUTOFF_MISMATCH', 'MISSING_FACT_COERCED_TO_ZERO', 'NON_ZERO_CENT_VARIANCE',
  ])
  assert.ok(all.every(fault => fault.status === 'BLOCKED' && fault.receipt?.sha256 && !fault.confirmationToken))
  assert.ok(all[0].findings.every(finding => finding.varianceCents! < 0n))
  assert.equal(all[1].findings[0].evidence!.form, '10-Q')
  assert.equal(all[2].findings[0].proposedCents, 0n)
  assert.equal(all[3].findings[0].varianceCents, -1n)
})

test('balanced adjustments require both gates and a replay returns the same read-back', async () => {
  const company = await loadCompany({ ticker: 'DDOG' }, '10-Q', false)
  const filing = requestedFiling(company, '10-Q')
  const schedule = buildSchedule(company, filing, 1000)
  const postings = samplePostings(company, filing)
  const preview = await verifyProposal(company, schedule, { postings })
  assert.equal(preview.status, 'AWAITING_CONFIRMATION')
  const invalid = await verifyProposal(company, schedule, { postings, confirmationToken: preview.confirmationToken })
  assert.equal(invalid.code, 'CONFIRMATION_MISMATCH')
  const action = { postings, confirmationToken: preview.confirmationToken, idempotencyKey: preview.idempotencyKey }
  const first = await verifyProposal(company, schedule, action)
  assert.equal(first.status, 'COMMITTED')
  assert.equal(first.beforeTotalCents, first.afterTotalCents)
  assert.ok(first.lines!.every(line => line.before.cents + line.deltaCents === line.afterCents))
  assert.deepEqual(await verifyProposal(company, schedule, { ...action, postings: postings.toReversed() }), first)
  assert.equal((await verifyProposal(company, schedule, { postings: [{ ...postings[0], deltaCents: '9' }, postings[1]] })).code, 'UNBALANCED_ENTRY')
  assert.equal((await verifyProposal(company, schedule, { postings: [{ ...postings[0], end: '2025-01-01' }, postings[1]] })).code, 'CUTOFF_MISMATCH')
})
