import {
  assets, cash, cashFlowCash, redeemableNci, restrictedCurrent, restrictedNoncurrent, restrictedTotal,
  tag, temporaryEquity, totalEquity,
} from './concepts.ts'
import type { Check, Company, FactPoint, Figure, Filing, StatementLine } from './domain.ts'
import { toCents } from './money.ts'

export const durationDays = (start: string, end: string) => Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1
export const nextDay = (day: string) => new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)

export function fact(
  company: Company, filing: Filing, aliases: readonly string[], period: 'instant' | 'quarter' | 'ytd' = 'instant',
): FactPoint | undefined {
  for (const local of aliases) {
    const matches = company.facts.filter(p => p.concept === tag(local) && p.accn === filing.accn && p.end === filing.end
      && (period === 'instant' ? !p.start
        : p.start && (period === 'ytd' || (durationDays(p.start, p.end) >= 75 && durationDays(p.start, p.end) <= 106))))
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
  const lhs = figure('Total assets', get(assets))
  const crossCheck = figure('Reported liabilities and equity', get(['LiabilitiesAndStockholdersEquity']))
  const liability = get(['Liabilities'])
  const current = get(['LiabilitiesCurrent'])
  const noncurrent = get(['LiabilitiesNoncurrent'])
  const liabilities = liability ? [liability] : current && noncurrent ? [current, noncurrent] : []
  const equity = get(totalEquity)
  const noncontrolling = equity?.concept === tag('StockholdersEquity') ? get(['MinorityInterest']) : undefined
  const temporary = temporaryComponents(company, filing)
  const components = [...liabilities, equity, noncontrolling, ...temporary].filter(p => p !== undefined)
  const rhs = liabilities.length && equity ? sum('Liabilities + equity', components, 'Sum of disclosed balance sheet components.') : crossCheck
  const note = !rhs ? 'The filing has no supported liabilities-and-equity total or complete component set.'
    : rhs === crossCheck ? 'Compares assets to the filing’s combined liabilities-and-equity line.'
      : temporary.length ? 'Adds disclosed temporary equity to liabilities and permanent equity.'
        : 'Adds reported liabilities and equity at the same balance sheet cutoff.'
  const check = compare('balance-sheet', 'Balance sheet identity', lhs, rhs, note, 'BALANCE_SHEET_VARIANCE')
  if (crossCheck && rhs !== crossCheck) {
    check.crossCheck = crossCheck
    if (lhs && lhs.cents !== crossCheck.cents && check.status === 'TIED') {
      return { ...compare('balance-sheet', check.label, lhs, crossCheck,
        'The reported combined total differs from assets. The component roll-up is shown separately.', 'REPORTED_TOTAL_VARIANCE'),
        crossCheck: rhs }
    }
  }
  return check
}

export function cashCheck(company: Company, filing: Filing): Check {
  const lhs = figure('Cash flow ending cash', observed(company, filing, 'cashFlowEnding')
    ?? fact(company, filing, cashFlowCash.filter(name => !(cash as readonly string[]).includes(name))))
  const bs = observed(company, filing, 'balanceCash') ?? fact(company, filing, cash)
  const restricted = fact(company, filing, restrictedTotal)
  const parts = restricted ? [restricted] : [fact(company, filing, restrictedCurrent), fact(company, filing, restrictedNoncurrent)]
    .filter(p => p !== undefined)
  const rhs = bs && (parts.length
    ? sum('Balance sheet cash + restricted cash', [bs, ...parts], 'Adds disclosed restricted cash from the filing.')
    : figure('Balance sheet cash', bs))
  const note = parts.length ? 'Adds the filing’s restricted-cash facts to cash and cash equivalents.'
    : lhs && rhs && lhs.cents === rhs.cents ? 'Reported ending cash equals balance sheet cash. No bridge is needed.'
      : 'A supported restricted-cash bridge or a statement line is missing.'
  const check = compare('cash', 'Cash flow to balance sheet', lhs, rhs, note, 'CASH_BRIDGE_VARIANCE')
  if (check.status === 'DRIFT' && !parts.length) return { ...check, status: 'REVIEW', code: 'RESTRICTED_CASH_BRIDGE_MISSING' }
  return check
}

export function netIncomeCheck(company: Company, filing: Filing): Check {
  const lhs = figure('Income statement net income', observed(company, filing, 'incomeNet'))
  const rhs = figure('Operating cash flow starting net income', observed(company, filing, 'cashFlowNet'))
  const note = lhs && rhs
    ? 'Matches the net income rows in the two SEC statement reports for the same fiscal duration.'
    : 'Separate SEC statement rows are required. The Company Facts API can consolidate identical values across statements.'
  return compare('net-income', 'Net income across statements', lhs, rhs, note, 'NET_INCOME_VARIANCE')
}
