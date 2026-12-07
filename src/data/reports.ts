import { cash, cashFlowCash, netIncome, operatingCash, tag } from '../engine/concepts.ts'
import { forms, type EdgarData, type Filing, type Observation, type StatementLine } from '../engine/domain.ts'
import { toCents } from '../engine/money.ts'
import { filingsFrom } from './normalize.ts'

export const secHeaders = {
  'User-Agent': 'DaveBettner-EdgarTieOut/1.0 (dbett4@gmail.com)',
  Accept: 'application/json',
}

export async function secText(url: string): Promise<string> {
  const response = await fetch(url, { headers: secHeaders, signal: AbortSignal.timeout(9000), redirect: 'manual' })
  if (response.status >= 300 && response.status < 400) throw new Error(`SEC returned unexpected redirect HTTP ${response.status}.`)
  if (!response.ok) throw new Error(`SEC returned HTTP ${response.status}.`)
  return response.text()
}

const days = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / 86400000 + 1
type Report = 'cashFlow' | 'income' | 'balance'

function reportFiles(summary: string): Partial<Record<Report, string>> {
  const files: Partial<Record<Report, string>> = {}
  for (const [record] of summary.matchAll(/<Report\b[^>]*>[\s\S]*?<\/Report>/g)) {
    if (!record.includes('<MenuCategory>Statements</MenuCategory>')) continue
    const title = record.match(/<ShortName>(.*?)<\/ShortName>/)?.[1] ?? ''
    const file = record.match(/<HtmlFileName>(R\d+\.htm)<\/HtmlFileName>/)?.[1]
    if (!file || /parenthetical/i.test(title)) continue
    if (/\bcash flows?\b/i.test(title)) files.cashFlow ??= file
    else if (/balance sheets?|financial position/i.test(title)) files.balance ??= file
    else if (/\b(operations|income|earnings|profit and loss)\b/i.test(title) && !/comprehensive|equity|per share/i.test(title)) files.income ??= file
  }
  return files
}

function plain(html: string): string {
  return html.replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Math.min(0x10ffff, Number(code))))
    .replace(/&(?:nbsp|#xA0);/gi, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
}

function columns(html: string): { end: string; months?: number }[] {
  const groups: number[] = []
  const ends: string[] = []
  for (const [, attrs, contents] of html.matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/gi)) {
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

function valueInCell(cell: string, scale: number): string | undefined {
  const raw = plain(cell.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '')).replace(/[,$\s]/g, '')
  if (/^[—–-]$/.test(raw)) return '0'
  const signed = raw.replace(/^\((.*)\)$/, '-$1')
  if (/^-?\d+(\.\d+)?$/.test(signed)) return `${signed}e${scale}`
}

function extract(
  data: EdgarData, filing: Filing, html: string, file: string, line: StatementLine, start?: string,
): Observation | undefined {
  const table = html.match(/<table\b[^>]*class="report"[^>]*>([\s\S]*?)<\/table>/i)?.[1]
  if (!table) return
  const period = start ? Math.round(days(start, filing.end) / 30.4375) : undefined
  const col = columns(table).findIndex(c => c.end === filing.end && (period === undefined || c.months === period))
  if (col < 0) return
  const scale = { thousands: 3, millions: 6, billions: 9 }[
    plain(table.split(/<\/tr>/i)[0]).match(/\$ in (Thousands|Millions|Billions)/i)?.[1]?.toLowerCase() as 'millions'
  ] ?? 0
  const allowed: readonly string[] = line === 'balanceCash' ? cash : line === 'cashFlowEnding' ? cashFlowCash : netIncome
  const hits: Observation[] = []
  for (const [tr] of table.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    const cells = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
    const local = cells[0]?.[1].match(/defref_us-gaap_(\w+)/)?.[1]
    if (!local || !allowed.includes(local)) continue
    const row = plain(cells[0][1])
    if (line === 'cashFlowEnding' && !/\bend(?:ing)?\b/i.test(row)) continue
    const label = line === 'incomeNet' || line === 'cashFlowNet'
    if (label && !/\b(net (income|loss|earnings)|profit|loss)\b/i.test(row)) continue
    const cell = cells[col + 1]?.[1]
    const val = cell === undefined ? undefined : valueInCell(cell, scale)
    if (!val) continue
    const concept = tag(local)
    // Prefer the unrounded company fact when it agrees with the rendered statement's precision.
    const shown = toCents(val)
    const quantum = 10n ** BigInt(scale + 2)
    const candidates = (data.facts[concept] ?? []).filter(p => p.accn === filing.accn && p.end === filing.end && p.start === start)
    const agrees = candidates.filter(point => {
      const cents = toCents(point.val)
      const magnitude = cents < 0n ? -cents : cents
      const rounded = ((magnitude + quantum / 2n) / quantum) * quantum
      return shown === cents || shown === (cents < 0n ? -rounded : rounded)
    })
    const exact = new Set(agrees.map(p => toCents(p.val)))
    hits.push({ concept, val: exact.size === 1 ? agrees[0].val : val, start, end: filing.end, file, row })
  }
  if (line === 'cashFlowNet' || line === 'cashFlowEnding') return hits[0]
  return allowed.map(local => hits.find(hit => hit.concept === tag(local))).find(Boolean)
}

export async function attachStatements(data: EdgarData, filing: Filing, get = secText): Promise<void> {
  const files = reportFiles(await get(filing.filingUrl + 'FilingSummary.xml'))
  const reports = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([role, file]) => {
    try {
      return [role, await get(filing.filingUrl + file)]
    } catch {
      return [role, '']
    }
  })))
  const start = operatingCash.flatMap(local => data.facts[tag(local)] ?? [])
    .filter(p => p.accn === filing.accn && p.end === filing.end && p.start)
    .map(p => p.start!)
    .sort()[0]
  const observations: Partial<Record<StatementLine, Observation>> = {}
  const lines = [
    ['balanceCash', 'balance', undefined], ['cashFlowEnding', 'cashFlow', undefined],
    ['cashFlowNet', 'cashFlow', start], ['incomeNet', 'income', start],
  ] as const
  for (const [line, role, from] of lines) {
    const file = files[role]
    if (!file || !reports[role] || ((line === 'cashFlowNet' || line === 'incomeNet') && !from)) continue
    const point = extract(data, filing, reports[role], file, line, from)
    if (point) observations[line] = point
  }
  data.statements[filing.accn] = observations
}

export function recentFilings(data: EdgarData): Filing[] {
  const filings = filingsFrom(data.cik, data.facts[tag('Assets')] ?? data.facts[tag('LiabilitiesAndStockholdersEquity')] ?? [])
  return forms.flatMap(form => filings.find(f => f.form === form) ?? [])
}
