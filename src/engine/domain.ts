export const forms = ['10-K', '10-Q'] as const
export type FilingForm = typeof forms[number]
export const fiscalPeriods = ['FY', 'Q1', 'Q2', 'Q3', 'Q4'] as const
export type FiscalPeriod = typeof fiscalPeriods[number]
export type Concept = `us-gaap:${string}`

export interface FactRecord {
  val: string
  start?: string
  end: string
  accn: string
  fy?: number
  fp?: FiscalPeriod
  form: FilingForm
  filed: string
  frame?: string
}

export interface FactPoint extends Omit<FactRecord, 'val'> {
  concept: Concept
  cents: bigint
  filingUrl: string
  reportUrl?: string
  statementRow?: string
}

export const statementLines = ['incomeNet', 'cashFlowNet', 'cashFlowEnding', 'balanceCash'] as const
export type StatementLine = typeof statementLines[number]
export interface Observation {
  concept: Concept
  val: string
  start?: string
  end: string
  file: string
  row: string
}

export interface EdgarData {
  ticker?: string
  cik: string
  entityName: string
  fetchedAt: string
  sourceUrl: string
  facts: Partial<Record<Concept, FactRecord[]>>
  statements: Record<string, Partial<Record<StatementLine, Observation>>>
}

export interface Provenance {
  source: 'live-sec-edgar' | 'bundled-sec-snapshot'
  fetchedAt: string
  sourceUrl: string
  fallbackReason?: string
}

export interface Filing {
  form: FilingForm
  end: string
  accn: string
  filed: string
  fy?: number
  fp?: FiscalPeriod
  filingUrl: string
}

export interface Company {
  ticker?: string
  cik: string
  entityName: string
  provenance: Provenance
  facts: FactPoint[]
  filings: Filing[]
  statements: EdgarData['statements']
}

export interface Figure {
  label: string
  cents: bigint
  start?: string
  end: string
  sources: FactPoint[]
  method?: string
}

export type CheckStatus = 'TIED' | 'DRIFT' | 'REVIEW'
export interface Check {
  id: 'balance-sheet' | 'cash' | 'net-income'
  label: string
  status: CheckStatus
  lhs?: Figure
  rhs?: Figure
  varianceCents?: bigint
  code: string
  note: string
  crossCheck?: Figure
}

export interface FluxRow {
  metric: string
  cutoff: 'ALIGNED' | 'EVIDENCE_MISSING' | 'CUTOFF_MISMATCH'
  current?: Figure
  prior?: Figure
  deltaCents?: bigint
  deltaBps?: bigint
  material?: boolean
}

export interface FluxComparison {
  basis: 'YoY' | 'YoY quarter' | 'QoQ'
  priorFiling?: Filing
  rows: FluxRow[]
}

export interface TieOutSchedule {
  company: Pick<Company, 'ticker' | 'cik' | 'entityName'>
  provenance: Provenance
  filing: Filing
  checks: Check[]
  flux: { thresholdBps: number; comparisons: FluxComparison[] }
}

export interface AuditReceipt {
  sha256: string
  scope: 'schedule' | 'proposal'
}
