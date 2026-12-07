import {
  assets, cash, cashFlowRestrictedCash, redeemableNci, restrictedCurrent, restrictedNoncurrent, restrictedTotal,
  tag, temporaryEquity, totalEquity,
} from './concepts.ts'
import type { Check, Company, FactPoint, Figure, Filing, StatementLine } from './domain.ts'
import { toCents } from './money.ts'
import { durationDays, isQuarter } from './periods.ts'

export function fact(
  company: Company, filing: Filing, aliases: readonly string[], period: 'instant' | 'quarter' | 'ytd' = 'instant',
): FactPoint | undefined {
  for (const local of aliases) {
    const matches = company.facts.filter(p => p.concept === tag(local) && p.accn === filing.accn && p.end === filing.end
      && (period === 'instant' ? !p.start : p.start && (period === 'ytd' || isQuarter(durationDays(p.start, p.end)))))
    matches.sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))
    const first = matches[0]
    if (first && !matches.some(p => p.start === first.start && p.cents !== first.cents)) return first
    if (first) return
  }
}

function observed(company: Company, filing: Filing, name: StatementLine): FactPoint | undefined {
  const line = company.statements[filing.accn]?.[name]
  if (!line) return
  return { ...filing, concept: line.concept, cents: toCents(line.val), start: line.start,
    reportUrl: filing.filingUrl + line.file, statementRow: line.row }
}

export function figure(label: string, point?: FactPoint): Figure | undefined {
  return point && { label, cents: point.cents, start: point.start, end: point.end, sources: [point] }
}

function sum(label: string, sources: FactPoint[], method: string): Figure {
  return { label, cents: sources.reduce((total, point) => total + point.cents, 0n), end: sources[0].end, sources, method }
}

function compare(
  id: Check['id'], label: string, lhs: Figure | undefined, rhs: Figure | undefined, note: string, failCode: string,
): Check {
  if (!lhs || !rhs) return { id, label, lhs, rhs, status: 'REVIEW', code: 'EVIDENCE_MISSING', note }
  if (lhs.end !== rhs.end || lhs.start !== rhs.start) {
    return { id, label, lhs, rhs, status: 'DRIFT', code: 'CUTOFF_MISMATCH', note }
  }
  const varianceCents = lhs.cents - rhs.cents
  return { id, label, lhs, rhs, varianceCents, status: varianceCents === 0n ? 'TIED' : 'DRIFT',
    code: varianceCents === 0n ? 'EXACT_MATCH' : failCode, note }
}

function temporaryComponents(company: Company, filing: Filing): FactPoint[] {
  const aggregate = fact(company, filing, ['TemporaryEquityCarryingAmount'])
  if (aggregate) return [aggregate]
  const parent = fact(company, filing, temporaryEquity)
  const nci = fact(company, filing, redeemableNci)
  return [parent, nci].filter(p => p !== undefined)
}

export function balanceCheck(company: Company, filing: Filing): Check {
  const get = (aliases: readonly string[]) => fact(company, filing, aliases)
  const label = 'Balance sheet identity'
  const lhs = figure('Total assets', get(assets))
  const reported = figure('Reported liabilities and equity', get(['LiabilitiesAndStockholdersEquity']))
  const liability = get(['Liabilities'])
  const current = get(['LiabilitiesCurrent'])
  const noncurrent = get(['LiabilitiesNoncurrent'])
  const liabilities = liability ? [liability] : current && noncurrent ? [current, noncurrent] : []
  const equity = get(totalEquity)
  if (!liabilities.length || !equity) {
    const rhs = reported && { ...reported, method: 'Reported total line check (separate Liabilities total not tagged)' }
    const note = rhs
      ? 'Compares assets to the filing\'s combined liabilities-and-equity line. The filing does not tag a separate liabilities total, so this is not an independent component sum.'
      : 'The filing has no supported liabilities-and-equity total or complete component set.'
    return compare('balance-sheet', label, lhs, rhs, note, 'BALANCE_SHEET_VARIANCE')
  }
  const noncontrolling = equity.concept === tag('StockholdersEquity') ? get(['MinorityInterest']) : undefined
  const temporary = temporaryComponents(company, filing)
  const components = [...liabilities, equity, noncontrolling, ...temporary].filter(p => p !== undefined)
  const rhs = sum('Liabilities + equity', components, 'Sum of disclosed balance sheet components.')
  const note = temporary.length ? 'Adds disclosed temporary equity to liabilities and permanent equity.'
    : 'Adds reported liabilities and equity at the same balance sheet cutoff.'
  const check = compare('balance-sheet', label, lhs, rhs, note, 'BALANCE_SHEET_VARIANCE')
  if (!reported) return check
  if (lhs && check.status === 'TIED' && lhs.cents !== reported.cents) {
    return { ...compare('balance-sheet', label, lhs, reported,
      'The reported combined total differs from assets. The component roll-up is shown separately.', 'REPORTED_TOTAL_VARIANCE'),
    crossCheck: rhs }
  }
  return { ...check, crossCheck: reported }
}

function restrictedBridges(company: Company, filing: Filing): FactPoint[][] {
  const totals = restrictedTotal.map(local => [fact(company, filing, [local])])
  const split = [fact(company, filing, restrictedCurrent), fact(company, filing, restrictedNoncurrent)]
  return [...totals, split].map(parts => parts.filter(p => p !== undefined)).filter(parts => parts.length > 0)
}

export function cashCheck(company: Company, filing: Filing): Check {
  const label = 'Cash flow to balance sheet'
  const lhs = figure('Cash flow ending cash', observed(company, filing, 'cashFlowEnding') ?? fact(company, filing, cashFlowRestrictedCash))
  const bs = observed(company, filing, 'balanceCash') ?? fact(company, filing, cash)
  const plain = figure('Balance sheet cash', bs)
  if (!bs || !plain) return compare('cash', label, lhs, undefined, 'Balance sheet cash is missing.', 'CASH_BRIDGE_VARIANCE')
  const bridged = restrictedBridges(company, filing).map(parts => sum('Balance sheet cash + restricted cash', [bs, ...parts],
    `Adds ${parts.map(p => p.concept).join(' and ')} from SEC Company Facts.`))
  const rhs = [...bridged, plain].find(candidate => candidate.cents === lhs?.cents) ?? bridged[0] ?? plain
  const note = rhs === plain ? 'Reported ending cash equals balance sheet cash. No restricted-cash bridge is needed.'
    : 'Adds the filing\'s restricted-cash facts to cash and cash equivalents.'
  const check = compare('cash', label, lhs, rhs, note, 'CASH_BRIDGE_VARIANCE')
  if (check.code !== 'CASH_BRIDGE_VARIANCE') return check
  if (rhs === plain) {
    return { ...check, status: 'REVIEW', code: 'RESTRICTED_CASH_BRIDGE_MISSING',
      note: 'Ending cash differs from balance sheet cash and the filing tags no supported restricted-cash fact to explain the gap.' }
  }
  return { ...check, status: 'REVIEW', code: 'RESTRICTED_CASH_BRIDGE_INCOMPLETE',
    note: 'The restricted-cash facts in SEC Company Facts do not close the gap. The filer may report restricted cash under tags or line items this engine does not read.' }
}

export function netIncomeCheck(company: Company, filing: Filing): Check {
  const lhs = figure('Income statement net income', observed(company, filing, 'incomeNet'))
  const rhs = figure('Operating cash flow starting net income', observed(company, filing, 'cashFlowNet'))
  const note = lhs && rhs
    ? 'Matches the net income rows in the two SEC statement reports for the same fiscal duration.'
    : 'Separate SEC statement rows are required. The Company Facts API can consolidate identical values across statements.'
  const check = compare('net-income', 'Net income across statements', lhs, rhs, note, 'NET_INCOME_VARIANCE')
  const lhsConcept = lhs?.sources[0].concept
  const rhsConcept = rhs?.sources[0].concept
  if (check.status !== 'DRIFT' || lhsConcept === rhsConcept) return check
  return { ...check, status: 'REVIEW', code: 'NET_INCOME_CONCEPT_MISMATCH',
    note: `The cash flow statement starts from ${rhsConcept} but the income statement has no ${rhsConcept} row. The gap is usually noncontrolling interest.` }
}
