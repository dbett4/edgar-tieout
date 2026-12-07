import { z } from 'zod'
import stored from './snapshots.json' with { type: 'json' }
import { flagships } from './flagships.ts'
import { exactSecJson, factsUrl, normalizeSec, requestedFiling, snapshotSchema, toCompany } from './normalize.ts'
import { fetchStatements, SecHttpError, secText, statementsComplete, type StatementObservations } from './reports.ts'
import type { Company, EdgarData, FilingForm } from '../engine/domain.ts'

const snapshots: EdgarData[] = snapshotSchema.parse(stored)
const tickerUrl = 'https://www.sec.gov/files/company_tickers.json'
const liveTtl = 10 * 60 * 1000
const tickerTtl = 24 * 60 * 60 * 1000
const tickerRow = z.object({ ticker: z.string().min(1), cik_str: z.number().int().positive().max(9999999999) })
type Lookup = { ticker: string; cik?: never } | { cik: string; ticker?: never }

export class LookupError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

class Cache<T> {
  private readonly entries = new Map<string, { promise: Promise<T>; expires: number }>()
  private readonly capacity: number
  private readonly ttl: number

  constructor(capacity: number, ttl: number) {
    this.capacity = capacity
    this.ttl = ttl
  }

  get(key: string, load: () => Promise<T>): Promise<T> {
    const current = this.entries.get(key)
    if (current && current.expires > Date.now()) return current.promise
    this.entries.delete(key)
    while (this.entries.size >= this.capacity) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    const promise = load().catch(error => {
      if (this.entries.get(key)?.promise === promise) this.entries.delete(key)
      throw error
    })
    this.entries.set(key, { promise, expires: Date.now() + this.ttl })
    return promise
  }
}

const normalizedTicker = (ticker: string) => ticker.toUpperCase().replaceAll('.', '-')
const knownTicker = new Cache<Map<string, string>>(1, tickerTtl)
const liveFacts = new Cache<EdgarData>(64, liveTtl)
const liveReports = new Cache<StatementObservations>(96, liveTtl)

async function resolveTicker(ticker: string): Promise<string> {
  const alias = normalizedTicker(ticker)
  const local = flagships.find(entry => entry.ticker === alias)
  if (local) return local.cik
  const map = await knownTicker.get(tickerUrl, async () => {
    const rows = z.record(z.string(), z.unknown()).parse(JSON.parse(await secText(tickerUrl)))
    const tickers = new Map<string, string>()
    for (const row of Object.values(rows)) {
      const parsed = tickerRow.safeParse(row)
      if (parsed.success) tickers.set(normalizedTicker(parsed.data.ticker), String(parsed.data.cik_str).padStart(10, '0'))
    }
    if (!tickers.size) throw new Error('SEC ticker map was empty.')
    return tickers
  })
  const cik = map.get(alias)
  if (!cik) throw new LookupError(404, 'Ticker was not found in the SEC ticker map.')
  return cik
}

export async function loadCompany(target: Lookup, form: FilingForm, live: boolean): Promise<Company> {
  const ticker = target.ticker ? normalizedTicker(target.ticker) : undefined
  const cik = target.cik?.padStart(10, '0')
  const bundled = snapshots.find(data => ticker ? data.ticker === ticker : data.cik === cik)
  if (!live && bundled) return toCompany(bundled, 'bundled-sec-snapshot')
  try {
    const resolved = cik ?? await resolveTicker(ticker ?? '')
    const data = await liveFacts.get(resolved, async () =>
      normalizeSec(exactSecJson(await secText(factsUrl(resolved))), resolved, new Date().toISOString()))
    const company = toCompany({ ...data, ticker: ticker ?? bundled?.ticker }, 'live-sec-edgar')
    const filing = requestedFiling(company, form)
    const observed = await liveReports.get(`${resolved}:${filing.accn}`, async () => {
      const statements = await fetchStatements(data, filing)
      if (bundled && !statementsComplete(statements)) throw new Error('SEC statement tables did not provide all four supported rows.')
      return statements
    }).catch(error => {
      if (bundled) throw error
      return {}
    })
    return { ...company, statements: { [filing.accn]: observed } }
  } catch (error) {
    if (error instanceof LookupError) throw error
    const message = error instanceof Error ? error.message : 'SEC data was unavailable.'
    if (bundled) return toCompany(bundled, 'bundled-sec-snapshot', message)
    if (error instanceof RangeError) throw new LookupError(422, message)
    if (error instanceof SecHttpError && error.status === 404) throw new LookupError(404, 'SEC company facts were not found for this CIK.')
    throw new LookupError(503, `Live SEC evidence is unavailable. ${message}`)
  }
}
