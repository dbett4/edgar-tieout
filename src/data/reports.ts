import { cash, cashFlowCash, cashFlowRestrictedCash, netIncome, operatingCash, tag } from '../engine/concepts.ts'
import type { Concept, EdgarData, Filing, Observation, StatementLine } from '../engine/domain.ts'
import { absolute, toCents } from '../engine/money.ts'
import { durationDays } from '../engine/periods.ts'

const userAgent = 'DaveBettner-EdgarTieOut/1.0 (dbett4@gmail.com)'

export class SecHttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function secText(url: string): Promise<string> {
  const accept = new URL(url).pathname.endsWith('.json') ? 'application/json' : 'text/html,application/xml,*/*'
  const response = await fetch(url, {
    headers: { 'User-Agent': userAgent, Accept: accept }, signal: AbortSignal.timeout(9000), redirect: 'manual',
  })
  if (response.status >= 300 && response.status < 400) {
    throw new SecHttpError(response.status, `SEC returned unexpected redirect HTTP ${response.status}.`)
  }
  if (!response.ok) throw new SecHttpError(response.status, `SEC returned HTTP ${response.status}.`)
  return response.text()
}

type Report = 'cashFlow' | 'income' | 'balance'
export type StatementObservations = Partial<Record<StatementLine, Observation>>

function reportFiles(summary: string): Partial<Record<Report, string>> {
  const files: Partial<Record<Report, string>> = {}
  let comprehensive: string | undefined
  for (const [record] of summary.matchAll(/<Report\b[^>]*>[\s\S]*?<\/Report>/g)) {
    if (!record.includes('<MenuCategory>Statements</MenuCategory>')) continue
    const title = record.match(/<ShortName>(.*?)<\/ShortName>/)?.[1] ?? ''
    const file = record.match(/<HtmlFileName>(R\d+\.htm)<\/HtmlFileName>/)?.[1]
    if (!file || /parenthetical/i.test(title)) continue
    if (/\bcash flows?\b/i.test(title)) files.cashFlow ??= file
    else if (/balance sheets?|financial position/i.test(title)) files.balance ??= file
    else if (/equity|per share/i.test(title)) continue
    else if (/comprehensive (income|loss|earnings)/i.test(title)) comprehensive ??= file
    else if (/\b(operations|income|earnings|profit and loss)\b/i.test(title)) files.income ??= file
  }
  files.income ??= comprehensive
  return files
}

function plain(html: string): string {
  return html.replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Math.min(0x10ffff, Number(code))))
    .replace(/&(?:nbsp|#xA0);/gi, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
}

function columns(table: string): { end: string; months?: number }[] {
  const groups: number[] = []
  const ends: string[] = []
  for (const [, attrs, contents] of table.matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/gi)) {
    const label = plain(contents)
    const months = label.match(/^(\d+) Months? Ended$/i)?.[1]
    if (months) {
      const span = Number(attrs.match(/colspan="(\d+)"/i)?.[1] ?? 1)
      for (let i = 0; i < span && i < 20; i++) groups.push(Number(months))
    }
    if (/^[A-Za-z]{3,9}\.? \d{1,2}, \d{4}$/.test(label)) {
      const time = Date.parse(label + ' UTC')
      if (Number.isFinite(time)) ends.push(new Date(time).toISOString().slice(0, 10))
    }
  }
  return ends.map((end, index) => ({ end, months: groups[index] }))
}

function labelColumns(table: string): number {
  return Number(table.match(/<th\b[^>]*class="tl"[^>]*>/i)?.[0].match(/colspan="(\d+)"/i)?.[1] ?? 1)
}

function scaleOf(table: string): number {
  const unit = plain(table.split(/<\/tr>/i)[0]).match(/\$ in (thousands|millions|billions)/i)?.[1].toLowerCase()
  return unit === 'thousands' ? 3 : unit === 'millions' ? 6 : unit === 'billions' ? 9 : 0
}

function valueInCell(cell: string, scale: number): string | undefined {
  const raw = plain(cell.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '')).replace(/[,$\s]/g, '')
  const signed = raw.replace(/^\((.*)\)$/, '-$1')
  if (/^-?\d+(\.\d+)?$/.test(signed)) return `${signed}e${scale}`
}

function preferUnroundedFact(
  data: EdgarData, filing: Filing, concept: Concept, start: string | undefined, shown: string, scale: number,
): string {
  const shownCents = toCents(shown)
  const quantum = 10n ** BigInt(scale + 2)
  const agrees = (data.facts[concept] ?? [])
    .filter(point => point.accn === filing.accn && point.end === filing.end && point.start === start)
    .filter(point => {
      const cents = toCents(point.val)
      const rounded = ((absolute(cents) + quantum / 2n) / quantum) * quantum
      return shownCents === cents || shownCents === (cents < 0n ? -rounded : rounded)
    })
  return new Set(agrees.map(point => toCents(point.val))).size === 1 ? agrees[0].val : shown
}

interface RowSpec {
  allowed: readonly string[]
  pick: 'first' | 'ranked'
  label?: RegExp
  start?: string
}

const netIncomeLabel = /\b(net (income|loss|earnings)|profit|loss)\b/i

function extract(data: EdgarData, filing: Filing, html: string, file: string, spec: RowSpec): Observation | undefined {
  const table = html.match(/<table\b[^>]*class="report"[^>]*>([\s\S]*?)<\/table>/i)?.[1]
  if (!table) return
  const { start } = spec
  const months = start ? Math.round(durationDays(start, filing.end) / 30.4375) : undefined
  const col = columns(table).findIndex(c => c.end === filing.end && (months === undefined || c.months === months))
  if (col < 0) return
  const offset = labelColumns(table)
  const scale = scaleOf(table)
  const hits: Observation[] = []
  for (const [tr] of table.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    const cells = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
    const local = cells[0]?.[1].match(/defref_us-gaap_(\w+)/)?.[1]
    if (!local || !spec.allowed.includes(local)) continue
    const row = plain(cells[0][1])
    if (/discontinued/i.test(row) || (spec.label && !spec.label.test(row))) continue
    const cell = cells[col + offset]?.[1]
    const shown = cell === undefined ? undefined : valueInCell(cell, scale)
    if (!shown) continue
    const concept = tag(local)
    hits.push({ concept, val: preferUnroundedFact(data, filing, concept, start, shown, scale), start, end: filing.end, file, row })
  }
  if (spec.pick === 'first') return hits[0]
  return spec.allowed.map(local => hits.find(hit => hit.concept === tag(local))).find(Boolean)
}

export async function fetchStatements(data: EdgarData, filing: Filing, get = secText): Promise<StatementObservations> {
  const files = reportFiles(await get(filing.filingUrl + 'FilingSummary.xml'))
  const reports: Partial<Record<Report, string>> = Object.fromEntries(await Promise.all(
    Object.entries(files).map(async ([role, file]) => [role, await get(filing.filingUrl + file)]),
  ))
  const start = operatingCash.flatMap(local => data.facts[tag(local)] ?? [])
    .filter(point => point.accn === filing.accn && point.end === filing.end && point.start)
    .map(point => point.start)
    .sort()[0]
  const read = (report: Report, spec: RowSpec) => {
    const file = files[report]
    const html = reports[report]
    return file && html ? extract(data, filing, html, file, spec) : undefined
  }
  const cashFlowNet = start ? read('cashFlow', { allowed: netIncome, pick: 'first', label: netIncomeLabel, start }) : undefined
  const sameConcept = cashFlowNet ? [cashFlowNet.concept.slice('us-gaap:'.length), ...netIncome] : netIncome
  return {
    balanceCash: read('balance', { allowed: [...cash, ...cashFlowRestrictedCash], pick: 'ranked' }),
    cashFlowEnding: read('cashFlow', { allowed: cashFlowCash, pick: 'ranked', label: /\bend(?:ing)?\b/i }),
    cashFlowNet,
    incomeNet: start ? read('income', { allowed: sameConcept, pick: 'ranked', label: netIncomeLabel, start }) : undefined,
  }
}

export function statementsComplete(observed: StatementObservations | undefined): boolean {
  return !!observed?.balanceCash && !!observed.cashFlowEnding && !!observed.cashFlowNet && !!observed.incomeNet
}
