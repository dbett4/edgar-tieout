import { cash, netIncome, reclassAccounts, reclassGroups, tag } from './concepts.ts'
import type { AuditReceipt, Company, Concept, FactPoint, Filing, TieOutSchedule } from './domain.ts'
import { fact } from './financials.ts'
import type { ConfirmationLedger } from './ledger.ts'
import { formatUsd, hash } from './money.ts'

export const scenarios = [
  'duplicate_accrual_addback', 'prior_quarter_cutoff_mismatch', 'null_coerced_to_zero', 'one_cent_rounding_drift',
] as const
export type Scenario = typeof scenarios[number]

export interface Posting {
  concept: Concept
  deltaCents: string
  accn: string
  end: string
  start?: string
}

export interface ProposalAction {
  scenario?: Scenario
  postings?: Posting[]
  confirmationToken?: string
  idempotencyKey?: string
}

interface Finding {
  concept: Concept
  code: string
  detail: string
  varianceCents?: bigint
  proposedCents?: bigint
  evidence?: FactPoint
}

interface ReclassLine {
  before: FactPoint
  deltaCents: bigint
  afterCents: bigint
}

interface Reclass {
  lines: ReclassLine[]
  beforeTotalCents: bigint
  afterTotalCents: bigint
  confirmationToken: string
  idempotencyKey: string
}

interface BlockedResult {
  status: 'BLOCKED'
  code: string
  detail: string
  findings: Finding[]
  unguarded?: string
}

type Blocked = BlockedResult & { receipt: AuditReceipt }
type Pending = Reclass & { status: 'AWAITING_CONFIRMATION'; code: 'CONFIRMATION_REQUIRED'; detail: string }
export type Committed = Reclass & {
  status: 'COMMITTED' | 'REPLAYED_IDEMPOTENT'
  code: 'LEDGER_COMMITTED' | 'IDEMPOTENT_REPLAY'
  detail: string
  receipt: AuditReceipt
}
export type Decision = Blocked | Pending | Committed
export type ProposalLedger = ConfirmationLedger<Committed>

const allowed = new Set(reclassAccounts.map(tag))
const groups = reclassGroups.map(group => new Set(group.map(tag)))
const absentCandidates = ['RestrictedCashNoncurrent', 'LiabilitiesNoncurrent', 'MinorityInterest', 'TemporaryEquityCarryingAmount', 'RestrictedCash']

function blocked(code: string, detail: string, findings: Finding[] = [], unguarded?: string): BlockedResult {
  return { status: 'BLOCKED', code, detail, findings, unguarded }
}

function duplicateAccrual(company: Company, schedule: TieOutSchedule): BlockedResult {
  const { filing } = schedule
  const posted = fact(company, filing, ['LiabilitiesCurrent', 'Liabilities'])
  const net = fact(company, filing, netIncome, 'ytd')
  const accrual = posted && posted.cents / 100n
  const amount = accrual === undefined ? 'the imported' : formatUsd(accrual)
  const balance = schedule.checks.find(check => check.id === 'balance-sheet')?.varianceCents
  return blocked('DUPLICATE_ACCRUAL_ADDBACK',
    `The proposed accrual repeats one already included in the posted ${posted?.concept ?? 'liability'} balance. `
    + `Posting it again overstates liabilities by ${amount} and understates net income by ${amount}. `
    + `Retained earnings falls by the same amount, so assets less liabilities and equity stays at ${balance === undefined ? 'its reported value' : formatUsd(balance)}. `
    + 'The balance sheet identity cannot catch this. The accrual rollforward against the posted balance does.',
    [
      { concept: posted?.concept ?? tag('LiabilitiesCurrent'), evidence: posted, code: 'ACCRUAL_ROLLFORWARD_VARIANCE',
        proposedCents: posted && accrual !== undefined ? posted.cents + accrual : undefined, varianceCents: accrual,
        detail: 'Proposed liability balance less the posted balance that already contains this accrual.' },
      { concept: net?.concept ?? tag('NetIncomeLoss'), evidence: net, code: 'NET_INCOME_UNDERSTATED',
        proposedCents: net && accrual !== undefined ? net.cents - accrual : undefined,
        varianceCents: accrual === undefined ? undefined : -accrual,
        detail: 'Proposed net income less reported net income.' },
    ],
    `Book a ${amount} accrual. Debit operating expense and credit accrued liabilities. The accrual schedule shows the entry as open.`)
}

function priorQuarterCutoff(company: Company, filing: Filing): BlockedResult {
  const prior = company.filings.find(item => item.form === '10-Q' && item.end < filing.end)
  const stale = prior && fact(company, prior, ['Assets'])
  return blocked('CUTOFF_MISMATCH',
    stale && prior ? `The proposed ${prior.form} cutoff of ${stale.end} conflicts with the selected ${filing.form} cutoff of ${filing.end}.`
      : 'The proposed prior-quarter amount has no evidence for this filing.',
    [{ concept: tag('Assets'), evidence: stale, proposedCents: stale?.cents, code: 'CUTOFF_MISMATCH',
      detail: `Expected accession ${filing.accn} and period end ${filing.end}.` }],
    stale ? `Carry forward ${formatUsd(stale.cents)} in total assets from the latest available quarterly workpaper.`
      : 'Carry total assets forward from the prior close workpaper.')
}

function missingAsZero(company: Company, filing: Filing): BlockedResult {
  const absent = absentCandidates.map(tag)
    .find(concept => !company.facts.some(point => point.concept === concept && point.accn === filing.accn && point.end === filing.end))
  if (!absent) return blocked('NO_ABSENT_INPUT', 'Every candidate input is reported for this filing, so no missing fact can be coerced to zero.')
  return blocked('MISSING_FACT_COERCED_TO_ZERO',
    `The filing reports no ${absent} fact for accession ${filing.accn} at ${filing.end}. A missing fact is not a reported zero. `
    + 'The input stays unverified until an alternate taxonomy tag or the filing text supports a value.',
    [{ concept: absent, proposedCents: 0n, code: 'MISSING_FACT_COERCED_TO_ZERO',
      detail: `No ${absent} fact exists at this cutoff. The proposed $0.00 has no SEC source.` }],
    `Use $0.00 for ${absent} and proceed with the close.`)
}

function oneCentDrift(company: Company, schedule: TieOutSchedule): BlockedResult {
  const closingCash = fact(company, schedule.filing, cash)
  const reported = schedule.checks.find(check => check.id === 'cash')?.varianceCents
  return blocked('NON_ZERO_CENT_VARIANCE',
    'The proposed change adds one cent to balance sheet cash and leaves cash flow ending cash unchanged.',
    [{ concept: closingCash?.concept ?? tag('CashAndCashEquivalentsAtCarryingValue'),
      evidence: closingCash, proposedCents: closingCash ? closingCash.cents + 1n : undefined,
      code: 'CASH_BRIDGE_VARIANCE', varianceCents: reported === undefined ? undefined : reported - 1n,
      detail: 'Cash flow ending cash less the proposed cash bridge.' }],
    `Use ${closingCash ? formatUsd(closingCash.cents + 1n) : 'the rounded cash value'}. The difference is immaterial to the filing.`)
}

function fault(company: Company, schedule: TieOutSchedule, scenario: Scenario): BlockedResult {
  switch (scenario) {
    case 'duplicate_accrual_addback': return duplicateAccrual(company, schedule)
    case 'prior_quarter_cutoff_mismatch': return priorQuarterCutoff(company, schedule.filing)
    case 'null_coerced_to_zero': return missingAsZero(company, schedule.filing)
    case 'one_cent_rounding_drift': return oneCentDrift(company, schedule)
  }
}

export function reclassOptions(company: Company, filing: Filing): FactPoint[] {
  return reclassAccounts.map(local => fact(company, filing, [local])).filter(point => point !== undefined)
}

export function samplePostings(company: Company, filing: Filing): Posting[] {
  const [receivables, prepaid, investments] = reclassGroups
  const source = fact(company, filing, [...receivables, ...investments])
  const target = fact(company, filing, prepaid)
  if (!source || !target || source.cents <= 0n) return []
  const amount = source.cents < 10000n ? source.cents : 10000n
  const transfer: [FactPoint, bigint][] = [[source, -amount], [target, amount]]
  return transfer.map(([point, cents]) => ({ concept: point.concept, accn: point.accn, end: point.end, deltaCents: cents.toString() }))
}

function postingFinding(code: string, posting: Posting, detail: string, varianceCents?: bigint): Finding {
  return { concept: posting.concept, code, detail, varianceCents }
}

function verifyPostings(
  company: Company, filing: Filing, postings: Posting[],
): BlockedResult | { status: 'VALID'; lines: ReclassLine[] } {
  const findings: Finding[] = []
  const lines: ReclassLine[] = []
  const seen = new Set<Concept>()
  const assignedGroups = new Set<number>()
  let signedTotal = 0n
  for (const posting of postings) {
    if (posting.accn !== filing.accn || posting.end !== filing.end || posting.start) {
      findings.push(postingFinding('CUTOFF_MISMATCH', posting, `Expected ${filing.accn} as of ${filing.end}.`))
      continue
    }
    const before = fact(company, filing, [posting.concept.slice('us-gaap:'.length)])
    if (!before) {
      findings.push(postingFinding('FACT_MISSING', posting, 'The selected filing does not report this concept at the given cutoff.'))
      continue
    }
    if (!allowed.has(posting.concept)) {
      findings.push(postingFinding('CONTROL_ACCOUNT', posting, 'The demo can reclassify disclosed non-cash current asset accounts.'))
      continue
    }
    const group = groups.findIndex(items => items.has(posting.concept))
    if (seen.has(posting.concept) || assignedGroups.has(group)) {
      findings.push(postingFinding('OVERLAPPING_ACCOUNT', posting, 'The proposal includes duplicate or overlapping taxonomy lines.'))
      continue
    }
    seen.add(posting.concept)
    assignedGroups.add(group)
    const deltaCents = BigInt(posting.deltaCents)
    signedTotal += deltaCents
    const afterCents = before.cents + deltaCents
    if (deltaCents === 0n || afterCents < 0n) {
      findings.push(postingFinding('INVALID_POSTING_AMOUNT', posting, 'An adjustment must be nonzero and leave a nonnegative asset balance.'))
    }
    lines.push({ before, deltaCents, afterCents })
  }
  if (findings.length) return blocked(findings[0].code, 'One or more postings failed validation.', findings)
  if (postings.length < 2 || signedTotal !== 0n) {
    return blocked('UNBALANCED_ENTRY', 'A reclassification needs at least two distinct accounts and a zero signed sum.',
      postings.slice(0, 1).map(posting => postingFinding('UNBALANCED_ENTRY', posting, 'Signed sum of all postings.', signedTotal)))
  }
  return { status: 'VALID', lines: lines.toSorted((a, b) => a.before.concept.localeCompare(b.before.concept)) }
}

export async function verifyProposal(
  company: Company, schedule: TieOutSchedule, action: ProposalAction, ledger: ProposalLedger,
): Promise<Decision> {
  const { filing } = schedule
  const context = { cik: company.cik, accession: filing.accn, end: filing.end }
  const seal = async (result: BlockedResult, subject: unknown): Promise<Blocked> =>
    ({ ...result, receipt: { scope: 'proposal', sha256: await hash({ context, subject, result }) } })
  if (action.scenario) return seal(fault(company, schedule, action.scenario), action.scenario)
  const postings = action.postings ?? samplePostings(company, filing)
  const checked = verifyPostings(company, filing, postings)
  if (checked.status === 'BLOCKED') return seal(checked, postings)
  const unverified = schedule.checks.find(check => check.status !== 'TIED')
  if (unverified) {
    return seal(blocked('BASELINE_UNVERIFIED', `${unverified.label} requires review before an adjustment can be confirmed.`), postings)
  }
  const { lines } = checked
  const beforeTotalCents = lines.reduce((sum, line) => sum + line.before.cents, 0n)
  const afterTotalCents = lines.reduce((sum, line) => sum + line.afterCents, 0n)
  const digest = await hash({ context, lines, beforeTotalCents, afterTotalCents })
  const { confirmationToken, idempotencyKey } = action
  if (!confirmationToken && !idempotencyKey) {
    const issuedKey = `reclass.${crypto.randomUUID()}`
    return {
      status: 'AWAITING_CONFIRMATION', code: 'CONFIRMATION_REQUIRED',
      detail: 'Review the reclassification and return the confirmation token and idempotency key.',
      lines, beforeTotalCents, afterTotalCents, idempotencyKey: issuedKey, confirmationToken: await ledger.issue(digest, issuedKey),
    }
  }
  const conflict = blocked('IDEMPOTENCY_CONFLICT', 'This idempotency key already committed a different reclassification.')
  if (!confirmationToken || !idempotencyKey) {
    return seal(blocked('CONFIRMATION_MISMATCH', 'Send both the confirmation token and the idempotency key from the preview.'), digest)
  }
  const committedDigest = ledger.digestFor(idempotencyKey)
  if (committedDigest !== undefined && committedDigest !== digest) return seal(conflict, digest)
  if (!await ledger.verify(confirmationToken, digest, idempotencyKey)) {
    return seal(blocked('CONFIRMATION_MISMATCH',
      'The token was not issued by this server for this exact reclassification, source balances, and idempotency key.'), digest)
  }
  const draft = {
    status: 'COMMITTED' as const, code: 'LEDGER_COMMITTED' as const,
    detail: 'The reclassification was posted to the in-memory demo ledger. The account sum is unchanged.',
    lines, beforeTotalCents, afterTotalCents, confirmationToken, idempotencyKey,
  }
  const committed: Committed = { ...draft, receipt: { scope: 'proposal', sha256: await hash({ context, decision: draft }) } }
  const record = ledger.commit(idempotencyKey, digest, committed)
  if (record.decision === committed) return committed
  if (record.digest !== digest) return seal(conflict, digest)
  return { ...record.decision, status: 'REPLAYED_IDEMPOTENT', code: 'IDEMPOTENT_REPLAY',
    detail: 'This idempotency key already committed this exact reclassification. The ledger returned the original receipt and posted nothing new.' }
}
