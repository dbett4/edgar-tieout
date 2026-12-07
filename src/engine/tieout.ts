import type { AuditReceipt, Company, Filing, TieOutSchedule } from './domain.ts'
import { analyzeFlux } from './flux.ts'
import { balanceCheck, cashCheck, netIncomeCheck } from './financials.ts'
import { hash } from './money.ts'

export function buildSchedule(company: Company, filing: Filing, thresholdBps: number): TieOutSchedule {
  return {
    company: { ticker: company.ticker, cik: company.cik, entityName: company.entityName },
    provenance: company.provenance, filing,
    checks: [balanceCheck(company, filing), cashCheck(company, filing), netIncomeCheck(company, filing)],
    flux: { thresholdBps, comparisons: analyzeFlux(company, filing, thresholdBps) },
  }
}

export async function scheduleReceipt(schedule: TieOutSchedule): Promise<AuditReceipt> {
  return { scope: 'schedule', sha256: await hash(schedule) }
}
