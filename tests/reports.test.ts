import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchStatements } from '../src/data/reports.ts'
import { secFixture } from './sec-stub.ts'

test('footnote columns in SEC statements do not shift the value column', async () => {
  const { data, filing, files, get, record } = await secFixture('ORCL')
  assert.ok(files['R4.htm'].includes('<th class="tl" colspan="2"'))
  assert.ok(/<td class="th"[^>]*><sup><\/sup><\/td>/.test(files['R4.htm']))
  const observed = await fetchStatements(data, filing, get)
  assert.deepEqual([observed.incomeNet?.concept, observed.incomeNet?.val, observed.incomeNet?.file], ['us-gaap:NetIncomeLoss', '17087e6', 'R4.htm'])
  assert.deepEqual([observed.cashFlowNet?.concept, observed.cashFlowNet?.val], ['us-gaap:NetIncomeLoss', '17087e6'])
  assert.ok(observed.balanceCash && observed.cashFlowEnding)
  const start = observed.incomeNet!.start
  data.facts['us-gaap:NetIncomeLoss'] = [record('17086600000', start)]
  assert.equal((await fetchStatements(data, filing, get)).incomeNet?.val, '17086600000')
})

test('the income statement row uses the same concept that starts the cash flow statement', async () => {
  const { data, filing, files, get } = await secFixture('WMT')
  assert.ok(files['R3.htm'].includes('defref_us-gaap_NetIncomeLoss'))
  const observed = await fetchStatements(data, filing, get)
  assert.deepEqual([observed.cashFlowNet?.concept, observed.cashFlowNet?.val], ['us-gaap:ProfitLoss', '22270e6'])
  assert.deepEqual([observed.incomeNet?.concept, observed.incomeNet?.val], ['us-gaap:ProfitLoss', '22270e6'])
})

test('discontinued-operations rows and dash cells never stand in for ending cash', async () => {
  const { data, filing, files, get } = await secFixture('JNJ')
  assert.ok(files['R10.htm'].includes('discontinued operations, end of period'))
  const observed = await fetchStatements(data, filing, get)
  assert.deepEqual([observed.cashFlowEnding?.concept, observed.cashFlowEnding?.val],
    ['us-gaap:CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents', '19709e6'])
  assert.doesNotMatch(observed.cashFlowEnding!.row, /discontinued/i)
  const original = files['R10.htm']
  files['R10.htm'] = original.replace(/(Cash and cash equivalents, end of year[\s\S]*?<td class="nump">)19,709/, '$1—')
  assert.notEqual(files['R10.htm'], original)
  assert.equal((await fetchStatements(data, filing, get)).cashFlowEnding, undefined)
})

test('a single statement of comprehensive income supplies net income when no income statement exists', async () => {
  const { data, filing, files, get } = await secFixture('NOW')
  assert.ok(files['FilingSummary.xml'].includes('<ShortName>Consolidated Statements of Comprehensive Income</ShortName>'))
  assert.ok(!/<ShortName>Consolidated Statements of (Operations|Income)<\/ShortName>/.test(files['FilingSummary.xml']))
  const observed = await fetchStatements(data, filing, get)
  assert.deepEqual([observed.incomeNet?.concept, observed.incomeNet?.val, observed.incomeNet?.file], ['us-gaap:NetIncomeLoss', '1748e6', 'R5.htm'])
  assert.equal(observed.cashFlowNet?.val, '1748e6')
})

test('a failed statement download rejects instead of returning partial evidence', async () => {
  const { data, filing, files, get } = await secFixture('ORCL')
  delete files['R8.htm']
  await assert.rejects(fetchStatements(data, filing, get), /No fixture/)
})
