import { assets, cash, netIncome, operatingCash, revenues, totalEquity } from './concepts.ts'
import type { Company, Figure, Filing, FluxComparison, FluxRow } from './domain.ts'
import { absolute } from './money.ts'
import { durationDays, fact, figure, nextDay } from './financials.ts'

const metrics = [
  ['Revenue', revenues, true], ['Operating income', ['OperatingIncomeLoss'], true],
  ['Net income', netIncome, true], ['Operating cash flow', operatingCash, true],
  ['Cash and equivalents', cash, false], ['Assets', assets, false],
  ['Liabilities', ['Liabilities'], false], ['Equity', totalEquity, false],
] as const

function ytdAsQuarter(company: Company, filing: Filing, aliases: readonly string[], prior?: Filing): Figure | undefined {
  if (!prior) return
  const top = fact(company, filing, aliases, 'ytd')
  const bottom = fact(company, prior, aliases, 'ytd')
  if (!top?.start || !bottom?.start || top.start !== bottom.start || top.concept !== bottom.concept) return
  const start = nextDay(prior.end)
  const days = durationDays(start, filing.end)
  if (days < 75 || days > 106) return
  return {
    label: 'Derived quarter', start, end: top.end, cents: top.cents - bottom.cents, sources: [top, bottom],
    method: filing.form === '10-K' ? 'Full year less first nine months.' : 'Current year to date less prior quarter year to date.',
  }
}

function metricFigure(
  company: Company, filing: Filing, label: string, aliases: readonly string[],
  duration: boolean, basis: 'annual' | 'quarter',
): Figure | undefined {
  if (!duration) return figure(label, fact(company, filing, aliases))
  if (basis === 'annual') return figure(label, fact(company, filing, aliases, 'ytd'))
  const q4 = filing.form === '10-K'
  if (!q4) {
    const direct = fact(company, filing, aliases, 'quarter')
    if (direct) return figure(label, direct)
  }
  const preceding = company.filings.find(p => p.form === '10-Q' && p.end < filing.end)
  const derived = ytdAsQuarter(company, filing, aliases, preceding)
  return derived && { ...derived, label }
}

function fiscalMatch(current: Filing, prior: Filing, basis: FluxComparison['basis']): boolean {
  const gap = durationDays(prior.end, current.end) - 1
  if (basis === 'YoY') return current.form === '10-K' && prior.form === '10-K' && gap >= 350 && gap <= 380
  if (basis === 'YoY quarter') return current.form === '10-Q' && prior.form === '10-Q'
    && current.fp !== undefined && current.fp === prior.fp && gap >= 350 && gap <= 380
  const expected = current.fp === 'Q1' ? prior.form === '10-K'
    : current.fp === 'Q2' ? prior.form === '10-Q' && prior.fp === 'Q1'
      : current.fp === 'Q3' ? prior.form === '10-Q' && prior.fp === 'Q2' : false
  return current.form === '10-Q' && expected && gap >= 75 && gap <= 106
}

function cutoffAligned(current: Figure, prior: Figure, basis: FluxComparison['basis']): boolean {
  if (!current.start || !prior.start) return !current.start && !prior.start
  const currentDays = durationDays(current.start, current.end)
  const priorDays = durationDays(prior.start, prior.end)
  if (basis === 'YoY') return currentDays >= 350 && currentDays <= 380 && priorDays >= 350 && priorDays <= 380
  const validQuarters = currentDays >= 75 && currentDays <= 106 && priorDays >= 75 && priorDays <= 106
  return validQuarters && (basis === 'QoQ' ? current.start === nextDay(prior.end) : Math.abs(currentDays - priorDays) <= 8)
}

function compareMetric(
  metric: string, current: Figure | undefined, prior: Figure | undefined, basis: FluxComparison['basis'],
  fiscalAligned: boolean, thresholdBps: number,
): FluxRow {
  if (!current || !prior) return { metric, current, prior, cutoff: 'EVIDENCE_MISSING' }
  if (!fiscalAligned || !cutoffAligned(current, prior, basis)) return { metric, current, prior, cutoff: 'CUTOFF_MISMATCH' }
  const deltaCents = current.cents - prior.cents
  const denominator = absolute(prior.cents)
  const scaled = absolute(deltaCents) * 10000n
  const deltaBps = denominator ? ((scaled + denominator / 2n) / denominator) * (deltaCents < 0n ? -1n : 1n) : undefined
  const material = denominator ? scaled > denominator * BigInt(thresholdBps) : deltaCents !== 0n
  return { metric, current, prior, deltaCents, deltaBps, material, cutoff: 'ALIGNED' }
}

export function analyzeFlux(company: Company, filing: Filing, thresholdBps: number): FluxComparison[] {
  const earlier = company.filings.filter(item => item.end < filing.end)
  const peers: [FluxComparison['basis'], Filing | undefined][] = filing.form === '10-K'
    ? [['YoY', earlier.find(p => p.form === '10-K')]]
    : [
        ['YoY quarter', earlier.find(p => p.form === '10-Q' && p.fp === filing.fp && durationDays(p.end, filing.end) > 340)],
        ['QoQ', earlier[0]],
      ]
  return peers.map(([basis, priorFiling]) => {
    const durationBasis = basis === 'YoY' ? 'annual' : 'quarter'
    const aligned = !!priorFiling && fiscalMatch(filing, priorFiling, basis)
    return {
      basis, priorFiling,
      rows: metrics.map(([metric, aliases, duration]) => compareMetric(
        metric, metricFigure(company, filing, metric, aliases, duration, durationBasis),
        priorFiling && metricFigure(company, priorFiling, metric, aliases, duration, durationBasis), basis, aligned, thresholdBps,
      )),
    }
  })
}
