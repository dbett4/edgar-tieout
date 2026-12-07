import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCompany } from '../src/data/companies.ts'
import { requestedFiling } from '../src/data/normalize.ts'
import type { Company, FilingForm } from '../src/engine/domain.ts'
import { ConfirmationLedger } from '../src/engine/ledger.ts'
import { samplePostings, scenarios, verifyProposal, type Committed, type Decision, type Posting } from '../src/engine/proposal.ts'
import { buildSchedule } from '../src/engine/tieout.ts'

async function setup(ticker: string, form: FilingForm = '10-K') {
  const company = await loadCompany({ ticker }, form, false)
  const filing = requestedFiling(company, form)
  const schedule = buildSchedule(company, filing, 1000)
  const ledger = new ConfirmationLedger<Committed>('test-secret')
  return { company, filing, schedule, ledger, verify: (action: Parameters<typeof verifyProposal>[2]) => verifyProposal(company, schedule, action, ledger) }
}

function blocked(decision: Decision) {
  assert.equal(decision.status, 'BLOCKED', decision.code)
  if (decision.status !== 'BLOCKED') throw new Error('unreachable')
  return decision
}

function pending(decision: Decision) {
  assert.equal(decision.status, 'AWAITING_CONFIRMATION', decision.code)
  if (decision.status !== 'AWAITING_CONFIRMATION') throw new Error('unreachable')
  return decision
}

test('the four close faults are blocked with cent, source, and cutoff evidence', async () => {
  const { company, filing, verify } = await setup('NET')
  const all = await Promise.all(scenarios.map(scenario => verify({ scenario }).then(blocked)))
  assert.deepEqual(all.map(fault => fault.code), [
    'DUPLICATE_ACCRUAL_ADDBACK', 'CUTOFF_MISMATCH', 'MISSING_FACT_COERCED_TO_ZERO', 'NON_ZERO_CENT_VARIANCE',
  ])
  assert.ok(all.every(fault => fault.receipt.sha256.length === 64 && fault.unguarded))
  assert.equal(all[1].findings[0].evidence!.form, '10-Q')
  assert.equal(all[3].findings[0].varianceCents, -1n)
  const [missing] = all[2].findings
  assert.equal(missing.proposedCents, 0n)
  assert.equal(missing.evidence, undefined)
  assert.ok(!company.facts.some(point => point.concept === missing.concept && point.accn === filing.accn && point.end === filing.end))
  assert.ok(all[2].detail.includes(missing.concept))
})

test('a duplicate accrual overstates liabilities and understates net income while the balance sheet still balances', async () => {
  const { company, filing, schedule, verify } = await setup('MSFT')
  const fault = blocked(await verify({ scenario: 'duplicate_accrual_addback' }))
  const [liability, income] = fault.findings
  const posted = company.facts.find(point => point.concept === 'us-gaap:LiabilitiesCurrent' && point.accn === filing.accn && point.end === filing.end && !point.start)!
  const accrual = posted.cents / 100n
  assert.deepEqual([liability.code, liability.concept, liability.varianceCents, liability.proposedCents],
    ['ACCRUAL_ROLLFORWARD_VARIANCE', 'us-gaap:LiabilitiesCurrent', accrual, posted.cents + accrual])
  assert.deepEqual([income.code, income.varianceCents, income.proposedCents], ['NET_INCOME_UNDERSTATED', -accrual, income.evidence!.cents - accrual])
  assert.ok(fault.findings.every(finding => finding.code !== 'BALANCE_SHEET_VARIANCE'))
  assert.equal(schedule.checks[0].varianceCents, 0n)
  assert.match(fault.detail, /stays at \$0\.00/)
})

test('postings to control accounts, overlapping lines, or an unverified baseline are blocked', async () => {
  const { company, filing, verify } = await setup('DDOG', '10-Q')
  const [source, target] = samplePostings(company, filing)
  const posting = (concept: Posting['concept'], deltaCents: string): Posting => ({ concept, deltaCents, accn: filing.accn, end: filing.end })
  const control = blocked(await verify({ postings: [posting('us-gaap:Assets', '-100'), target] }))
  assert.equal(control.code, 'CONTROL_ACCOUNT')
  const receivable = company.facts.find(point => point.concept === 'us-gaap:AccountsReceivableNetCurrent' && point.accn === filing.accn && point.end === filing.end)!
  const withSibling: Company = { ...company, facts: [...company.facts, { ...receivable, concept: 'us-gaap:AccountsNotesAndOtherReceivablesNetCurrent' }] }
  const siblings = [posting('us-gaap:AccountsReceivableNetCurrent', '-100'), posting('us-gaap:AccountsNotesAndOtherReceivablesNetCurrent', '100')]
  const overlap = blocked(await verifyProposal(withSibling, buildSchedule(withSibling, filing, 1000), { postings: siblings },
    new ConfirmationLedger<Committed>('test-secret')))
  assert.equal(overlap.code, 'OVERLAPPING_ACCOUNT')
  const duplicate = blocked(await verify({ postings: [source, { ...source, deltaCents: '10000' }] }))
  assert.equal(duplicate.code, 'OVERLAPPING_ACCOUNT')
  const unbalanced = blocked(await verify({ postings: [{ ...source, deltaCents: '-9' }, target] }))
  assert.deepEqual([unbalanced.code, unbalanced.findings[0].varianceCents], ['UNBALANCED_ENTRY', 9991n])
  assert.equal(blocked(await verify({ postings: [{ ...source, end: '2025-01-01' }, target] })).code, 'CUTOFF_MISMATCH')

  const ledger = new ConfirmationLedger<Committed>('test-secret')
  const schedule = buildSchedule(company, filing, 1000)
  const drifting: Company = { ...company, facts: company.facts.filter(point => point.concept !== 'us-gaap:Assets') }
  const unverified = blocked(await verifyProposal(drifting, buildSchedule(drifting, filing, 1000), { postings: [source, target] }, ledger))
  assert.equal(unverified.code, 'BASELINE_UNVERIFIED')
  assert.equal(pending(await verifyProposal(company, schedule, { postings: [source, target] }, ledger)).code, 'CONFIRMATION_REQUIRED')
})

test('confirmation tokens are HMAC signed, bound to one payload and key, and commits replay idempotently', async () => {
  const { company, filing, verify, schedule } = await setup('DDOG', '10-Q')
  const postings = samplePostings(company, filing)
  const preview = pending(await verify({ postings }))
  assert.match(preview.confirmationToken, /^v1\.[a-f0-9]{32}\.[a-f0-9]{64}$/)
  assert.notEqual(pending(await verify({ postings })).confirmationToken, preview.confirmationToken)
  const { confirmationToken, idempotencyKey } = preview

  assert.equal(blocked(await verify({ postings, confirmationToken })).code, 'CONFIRMATION_MISMATCH')
  const forged = confirmationToken.replace(/.$/, last => last === '0' ? '1' : '0')
  assert.equal(blocked(await verify({ postings, confirmationToken: forged, idempotencyKey })).code, 'CONFIRMATION_MISMATCH')
  assert.equal(blocked(await verify({ postings, confirmationToken, idempotencyKey: 'reclass.other' })).code, 'CONFIRMATION_MISMATCH')
  const otherServer = new ConfirmationLedger<Committed>('another-secret')
  assert.equal(blocked(await verifyProposal(company, schedule, { postings, confirmationToken, idempotencyKey }, otherServer)).code, 'CONFIRMATION_MISMATCH')

  const first = await verify({ postings, confirmationToken, idempotencyKey })
  assert.equal(first.status, 'COMMITTED')
  if (first.status !== 'COMMITTED') return
  assert.equal(first.beforeTotalCents, first.afterTotalCents)
  assert.ok(first.lines.every(line => line.before.cents + line.deltaCents === line.afterCents))
  const replay = await verify({ postings: postings.toReversed(), confirmationToken, idempotencyKey })
  assert.equal(replay.status, 'REPLAYED_IDEMPOTENT')
  if (replay.status !== 'REPLAYED_IDEMPOTENT') return
  assert.deepEqual(replay.receipt, first.receipt)
  assert.deepEqual(replay.lines, first.lines)

  const changed = postings.map(posting => ({ ...posting, deltaCents: String(BigInt(posting.deltaCents) / 2n) }))
  const second = pending(await verify({ postings: changed }))
  const conflict = blocked(await verify({ postings: changed, confirmationToken: second.confirmationToken, idempotencyKey }))
  assert.equal(conflict.code, 'IDEMPOTENCY_CONFLICT')
  const committed = await verify({ postings: changed, confirmationToken: second.confirmationToken, idempotencyKey: second.idempotencyKey })
  assert.equal(committed.status, 'COMMITTED')
})
