import { cash, reclassAccounts, tag } from './concepts.ts'
import type { AuditReceipt, Company, Concept, FactPoint, Filing, TieOutSchedule } from './domain.ts'
import { fact } from './financials.ts'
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

type ReadBackLine = { before: FactPoint; deltaCents: bigint; afterCents: bigint }

interface Decision {
  status: 'BLOCKED' | 'AWAITING_CONFIRMATION' | 'COMMITTED'
  code: string
  detail: string
  findings: { concept: Concept; code: string; detail: string; varianceCents?: bigint; proposedCents?: bigint; evidence?: FactPoint }[]
  naive?: string
  confirmationToken?: string
  idempotencyKey?: string
  lines?: ReadBackLine[]
  beforeTotalCents?: bigint
  afterTotalCents?: bigint
  receipt?: AuditReceipt
}

const allowed = new Set(reclassAccounts.map(tag))
const oneCent = 1n

function fault(company: Company, schedule: TieOutSchedule, scenario: Scenario): Decision {
  const { filing } = schedule
  const baseline = (id: TieOutSchedule['checks'][number]['id']) => schedule.checks.find(check => check.id === id)?.varianceCents
  const liability = fact(company, filing, ['Liabilities'])
  const net = fact(company, filing, ['NetIncomeLoss', 'ProfitLoss'], 'ytd')
  const prior = company.filings.find(item => item.form === '10-Q' && item.end < filing.end)
  const stale = prior && fact(company, prior, ['Assets'])
  const absent = ['LiabilitiesNoncurrent', 'RestrictedCash', 'RestrictedCashNoncurrent']
    .find(concept => !fact(company, filing, [concept]))
  const closingCash = fact(company, filing, cash)
  const restricted = fact(company, filing, ['RestrictedCashAndCashEquivalents', 'RestrictedCashCurrent'])
  const accrual = liability ? liability.cents / 100n : undefined
  const adjusted = (id: TieOutSchedule['checks'][number]['id'], delta?: bigint) => {
    const reported = baseline(id)
    return reported === undefined || delta === undefined ? undefined : reported - delta
  }
  const findings: Record<Scenario, { code: string; detail: string; naive: string; fields: Decision['findings'] }> = {
    duplicate_accrual_addback: {
      code: 'DUPLICATE_ACCRUAL_ADDBACK',
      naive: `Increase accrued liabilities by ${accrual === undefined ? 'the imported accrual' : formatUsd(accrual)} and expense the same amount. The accrual schedule appears complete.`,
      detail: 'A duplicate accrual increases filed liabilities and lowers filed net income while the control totals remain unchanged.',
      fields: [
        { concept: liability?.concept ?? tag('Liabilities'), evidence: liability, code: 'BALANCE_SHEET_VARIANCE',
          proposedCents: liability && accrual !== undefined ? liability.cents + accrual : undefined,
          varianceCents: adjusted('balance-sheet', accrual), detail: 'Assets less the proposed liabilities and equity.' },
        { concept: net?.concept ?? tag('NetIncomeLoss'), evidence: net, code: 'NET_INCOME_VARIANCE',
          proposedCents: net && accrual !== undefined ? net.cents - accrual : undefined,
          varianceCents: adjusted('net-income', accrual), detail: 'Proposed income statement net income less cash flow starting net income.' },
      ],
    },
    prior_quarter_cutoff_mismatch: {
      code: 'CUTOFF_MISMATCH',
      naive: stale
        ? `Carry forward ${formatUsd(stale.cents)} in total assets from the latest available quarterly workpaper.`
        : 'Carry total assets forward from the prior close workpaper.',
      detail: stale && prior
        ? `The proposed ${prior.form} cutoff of ${stale.end} conflicts with the selected ${filing.form} cutoff of ${filing.end}.`
        : 'The proposed prior-quarter amount has no evidence for this filing.',
      fields: [{ concept: tag('Assets'), evidence: stale, proposedCents: stale?.cents, code: 'CUTOFF_MISMATCH',
        detail: `Expected accession ${filing.accn} and period end ${filing.end}.` }],
    },
    null_coerced_to_zero: {
      code: 'MISSING_FACT_COERCED_TO_ZERO',
      naive: `Use $0.00 for ${absent ?? 'the unavailable restricted-cash input'} and proceed with the close.`,
      detail: 'A missing fact cannot support a zero-dollar posting. Resolve the filing’s alternate taxonomy or leave the input unverified.',
      fields: [{ concept: tag(absent ?? 'RestrictedCash'), evidence: restricted, proposedCents: 0n, code: 'MISSING_FACT_COERCED_TO_ZERO',
        detail: 'No reported zero supports the proposed value for this input.' }],
    },
    one_cent_rounding_drift: {
      code: 'NON_ZERO_CENT_VARIANCE',
      naive: `Use ${closingCash ? formatUsd(closingCash.cents + oneCent) : 'the rounded cash value'}. The difference is immaterial to the filing.`,
      detail: 'The proposed change adds one cent to balance sheet cash and leaves cash flow ending cash unchanged.',
      fields: [{ concept: closingCash?.concept ?? tag('CashAndCashEquivalentsAtCarryingValue'),
        evidence: closingCash, proposedCents: closingCash ? closingCash.cents + oneCent : undefined,
        code: 'CASH_BRIDGE_VARIANCE', varianceCents: adjusted('cash', oneCent),
        detail: 'Cash flow ending cash less the proposed cash bridge.' }],
    },
  }
  const item = findings[scenario]
  return { status: 'BLOCKED', code: item.code, detail: item.detail, naive: item.naive, findings: item.fields }
}

export function samplePostings(company: Company, filing: Filing): Posting[] {
  // Choose distinct balance sheet lines. The aggregate prepaid line can overlap its prepaid or other-assets children.
  const source = fact(company, filing, ['AccountsReceivableNetCurrent', 'AccountsNotesAndOtherReceivablesNetCurrent',
    'DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent', 'MarketableSecuritiesCurrent', 'ShortTermInvestments'])
  const other = fact(company, filing, ['PrepaidExpenseAndOtherAssetsCurrent', 'OtherAssetsCurrent', 'PrepaidExpenseCurrent'])
  if (!source || !other || source.cents <= 0n) return []
  const amount = source.cents < 10000n ? source.cents : 10000n
  const transfer: [FactPoint, bigint][] = [[source, -amount], [other, amount]]
  return transfer.map(([point, cents]) => ({ concept: point.concept, accn: point.accn, end: point.end, deltaCents: cents.toString() }))
}

function postingFinding(code: string, posting: Posting, detail: string, varianceCents?: bigint): Decision['findings'][number] {
  return { concept: posting.concept, code, detail, varianceCents }
}

const groups = [
  new Set(['AccountsReceivableNetCurrent', 'AccountsNotesAndOtherReceivablesNetCurrent'].map(tag)),
  new Set(['PrepaidExpenseAndOtherAssetsCurrent', 'PrepaidExpenseCurrent', 'OtherAssetsCurrent'].map(tag)),
  new Set(['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent'].map(tag)),
]

function verifyPostings(company: Company, filing: Filing, postings: Posting[]): Decision {
  const findings: Decision['findings'] = []
  const lines: ReadBackLine[] = []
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
    if (seen.has(posting.concept) || (group >= 0 && assignedGroups.has(group))) {
      findings.push(postingFinding('OVERLAPPING_ACCOUNT', posting, 'The proposal includes duplicate or overlapping taxonomy lines.'))
      continue
    }
    seen.add(posting.concept)
    if (group >= 0) assignedGroups.add(group)
    const deltaCents = BigInt(posting.deltaCents)
    signedTotal += deltaCents
    const afterCents = before.cents + deltaCents
    if (deltaCents === 0n || afterCents < 0n) {
      findings.push(postingFinding('INVALID_POSTING_AMOUNT', posting, 'An adjustment must be nonzero and leave a nonnegative asset balance.'))
    }
    lines.push({ before, deltaCents, afterCents })
  }
  if (findings.length) return { status: 'BLOCKED', code: findings[0].code, detail: 'One or more postings failed validation.', findings }
  if (postings.length < 2 || signedTotal !== 0n) return {
    status: 'BLOCKED', code: 'UNBALANCED_ENTRY', detail: 'A reclassification needs at least two distinct accounts and a zero signed sum.',
    findings: postings.slice(0, 1).map(posting => postingFinding('UNBALANCED_ENTRY', posting, 'Signed sum of all postings.', signedTotal)),
  }
  return {
    status: 'AWAITING_CONFIRMATION', code: 'CONFIRMATION_REQUIRED',
    detail: 'Review the reclassification and return the confirmation token and idempotency key.',
    findings, lines,
  }
}

export async function verifyProposal(
  company: Company, schedule: TieOutSchedule, action: ProposalAction,
): Promise<Decision> {
  const { filing } = schedule
  const postings = action.postings ?? samplePostings(company, filing)
  const initial = action.scenario ? fault(company, schedule, action.scenario) : verifyPostings(company, filing, postings)
  const context = { cik: company.cik, accession: filing.accn, end: filing.end }
  if (initial.status === 'BLOCKED') {
    return { ...initial, receipt: { scope: 'proposal', sha256: await hash({ context, action: action.scenario ?? postings, decision: initial }) } }
  }
  const blockedCheck = schedule.checks.find(check => check.status !== 'TIED')
  if (blockedCheck) {
    const result: Decision = { status: 'BLOCKED', code: 'BASELINE_UNVERIFIED',
      detail: `${blockedCheck.label} requires review before an adjustment can be confirmed.`, findings: [] }
    return { ...result, receipt: { scope: 'proposal', sha256: await hash({ context, postings, result }) } }
  }
  const lines = initial.lines!.sort((a, b) => a.before.concept.localeCompare(b.before.concept))
  const beforeTotalCents = lines.reduce((sum, line) => sum + line.before.cents, 0n)
  const afterTotalCents = lines.reduce((sum, line) => sum + line.afterCents, 0n)
  const digest = await hash({ context, lines, beforeTotalCents, afterTotalCents })
  const confirmationToken = `confirm.${digest}`
  const idempotencyKey = `reclass.${digest}`
  const preview = { ...initial, lines, beforeTotalCents, afterTotalCents, confirmationToken, idempotencyKey }
  if (!action.confirmationToken && !action.idempotencyKey) return preview
  if (action.confirmationToken !== confirmationToken || action.idempotencyKey !== idempotencyKey) {
    const result: Decision = { status: 'BLOCKED', code: 'CONFIRMATION_MISMATCH',
      detail: 'The token and key must match the exact proposed adjustment and source balances.', findings: [] }
    return { ...result, receipt: { scope: 'proposal', sha256: await hash({ context, digest, result }) } }
  }
  const ledger = new Map(lines.map(line => [line.before.concept, line.before.cents]))
  for (const line of lines) ledger.set(line.before.concept, ledger.get(line.before.concept)! + line.deltaCents)
  const readBack = lines.map(line => ({ ...line, afterCents: ledger.get(line.before.concept)! }))
  const readBackTotal = readBack.reduce((sum, line) => sum + line.afterCents, 0n)
  if (readBackTotal !== beforeTotalCents || readBack.some((line, index) => line.afterCents !== lines[index].afterCents)) {
    const result: Decision = { status: 'BLOCKED', code: 'READ_BACK_MISMATCH', detail: 'The ledger did not match the confirmed adjustment.', findings: [] }
    return { ...result, receipt: { scope: 'proposal', sha256: await hash({ context, digest, result }) } }
  }
  const committed: Decision = {
    ...preview, lines: readBack, afterTotalCents: readBackTotal, status: 'COMMITTED', code: 'READ_BACK_VERIFIED',
    detail: 'The simulated ledger contains the confirmed balances. The before and after account totals match.',
  }
  return { ...committed, receipt: { scope: 'proposal', sha256: await hash({ context, decision: committed }) } }
}
