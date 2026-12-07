import { z } from 'zod'
import { concepts, tag } from '../engine/concepts.ts'
import {
  fiscalPeriods, forms, statementLines,
  type Company, type EdgarData, type FactRecord, type Filing, type FilingForm, type Provenance,
} from '../engine/domain.ts'
import { toCents } from '../engine/money.ts'

const date = /^\d{4}-\d{2}-\d{2}$/
const accession = /^\d{10}-\d{2}-\d{6}$/
const conceptSet = new Set(concepts.map(tag))

const conceptSchema = z.templateLiteral(['us-gaap:', z.string()])
const factSchema = z.object({
  val: z.string(), start: z.string().regex(date).optional(), end: z.string().regex(date), accn: z.string().regex(accession),
  fy: z.number().int().optional(), fp: z.enum(fiscalPeriods).optional(), form: z.enum(forms), filed: z.string().regex(date),
  frame: z.string().optional(),
})
const observationSchema = z.object({
  concept: conceptSchema, val: z.string(), start: z.string().optional(), end: z.string(), file: z.string(), row: z.string(),
})
export const snapshotSchema = z.array(z.object({
  ticker: z.string().optional(), cik: z.string().regex(/^\d{10}$/), entityName: z.string(),
  fetchedAt: z.string(), sourceUrl: z.string(),
  facts: z.partialRecord(conceptSchema, z.array(factSchema)),
  statements: z.record(z.string(), z.partialRecord(z.enum(statementLines), observationSchema)),
}))

function filingUrl(cik: string, accn: string): string {
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accn.replaceAll('-', '')}/`
}

export function factsUrl(cik: string): string {
  return `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

export function exactSecJson(body: string): unknown {
  return JSON.parse(body, (key: string, value: unknown, context?: { source?: string }) => {
    if (key !== 'val' || typeof value !== 'number') return value
    return context?.source ?? (Number.isSafeInteger(value) ? String(value) : null)
  })
}

function parseFact(raw: unknown): FactRecord | undefined {
  const { val, start, end, accn, fy, fp, form, filed, frame } = object(raw)
  if (typeof val !== 'string' || typeof end !== 'string' || !date.test(end)
    || typeof accn !== 'string' || !accession.test(accn) || typeof filed !== 'string' || !date.test(filed)
    || filed < end || (form !== '10-K' && form !== '10-Q')
    || (start !== undefined && (typeof start !== 'string' || !date.test(start) || start > end))) return
  try { toCents(val) } catch { return }
  const period = fiscalPeriods.find(item => item === fp)
  return {
    val, ...(start ? { start } : {}), end, accn,
    ...(typeof fy === 'number' && Number.isInteger(fy) ? { fy } : {}),
    ...(period ? { fp: period } : {}),
    form, filed, ...(typeof frame === 'string' ? { frame } : {}),
  }
}

export function filingsFrom<T extends FactRecord>(cik: string, rows: T[]): Filing[] {
  const byAccn = new Map<string, Filing>()
  for (const { accn, end, form, filed, fy, fp } of rows) {
    if (!byAccn.has(accn) || byAccn.get(accn)!.end < end) {
      byAccn.set(accn, { accn, end, form, filed, fy, fp, filingUrl: filingUrl(cik, accn) })
    }
  }
  return [...byAccn.values()].sort((a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed))
    .filter((row, i, all) => all.findIndex(other => other.form === row.form && other.end === row.end) === i)
}

export function normalizeSec(body: unknown, cik: string, fetchedAt: string, ticker?: string): EdgarData {
  const raw = object(body)
  const gaap = object(object(raw.facts)['us-gaap'])
  if (String(raw.cik).padStart(10, '0') !== cik || typeof raw.entityName !== 'string') {
    throw new Error('SEC company response did not match the requested CIK.')
  }
  const allFacts: EdgarData['facts'] = {}
  for (const [local, definition] of Object.entries(gaap)) {
    const concept = tag(local)
    if (!conceptSet.has(concept)) continue
    const unit = object(object(definition).units).USD
    if (!Array.isArray(unit)) continue
    allFacts[concept] = unit.map(parseFact).filter(row => row !== undefined)
  }
  const filingIndex = (allFacts[tag('Assets')] ?? allFacts[tag('LiabilitiesAndStockholdersEquity')] ?? [])
    .filter(row => !row.start)
  if (!filingIndex.length) throw new RangeError('No USD 10-K or 10-Q balance sheet facts were available.')
  const filings = filingsFrom(cik, filingIndex)
  const recent = forms.flatMap(form => filings.filter(row => row.form === form).slice(0, form === '10-K' ? 3 : 8))
  const endByAccn = new Map(recent.map(f => [f.accn, f.end]))
  const facts: EdgarData['facts'] = {}
  for (const [concept, rows] of Object.entries(allFacts) as [keyof typeof allFacts, FactRecord[]][]) {
    const retained = rows.filter(row => row.end === endByAccn.get(row.accn))
    if (retained.length) facts[concept] = retained
  }
  return { ticker, cik, entityName: raw.entityName, fetchedAt, sourceUrl: factsUrl(cik), facts, statements: {} }
}

export function toCompany(data: EdgarData, source: Provenance['source'], fallbackReason?: string): Company {
  const facts = (Object.entries(data.facts) as [keyof typeof data.facts, FactRecord[]][]).flatMap(([concept, rows]) =>
    rows.map(({ val, ...row }) => ({ ...row, concept, cents: toCents(val), filingUrl: filingUrl(data.cik, row.accn) })),
  )
  const filingIndex = (data.facts[tag('Assets')] ?? data.facts[tag('LiabilitiesAndStockholdersEquity')] ?? [])
    .filter(row => !row.start)
  return {
    ticker: data.ticker, cik: data.cik, entityName: data.entityName, facts,
    filings: filingsFrom(data.cik, filingIndex), statements: data.statements,
    provenance: { source, fetchedAt: data.fetchedAt, sourceUrl: data.sourceUrl, fallbackReason },
  }
}

export function requestedFiling(company: Company, form: FilingForm): Filing {
  const filing = company.filings.find(item => item.form === form)
  if (!filing) throw new RangeError(`No ${form} filing with supported USD facts is available.`)
  return filing
}
