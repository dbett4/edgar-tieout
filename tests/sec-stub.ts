import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import type { EdgarData, FactRecord, Filing } from '../src/engine/domain.ts'

const fixtureSchema = z.object({
  ticker: z.string(), cik: z.string(), accn: z.string(), end: z.string(), filed: z.string(), filingUrl: z.string(),
  operatingCash: z.array(z.object({ val: z.string(), start: z.string() })),
  files: z.record(z.string(), z.string()),
})

export async function secFixture(ticker: string) {
  const raw = fixtureSchema.parse(JSON.parse(await readFile(new URL(`./fixtures/sec/${ticker}.json`, import.meta.url), 'utf8')))
  const filing: Filing = { form: '10-K', end: raw.end, accn: raw.accn, filed: raw.filed, filingUrl: raw.filingUrl }
  const record = (val: string, start?: string): FactRecord => ({ val, start, end: raw.end, accn: raw.accn, form: '10-K', filed: raw.filed })
  const data: EdgarData = {
    cik: raw.cik, entityName: ticker, fetchedAt: '2026-12-07T00:00:00.000Z', sourceUrl: '', statements: {},
    facts: { 'us-gaap:NetCashProvidedByUsedInOperatingActivities': raw.operatingCash.map(point => record(point.val, point.start)) },
  }
  const files = { ...raw.files }
  const get = async (url: string) => {
    const file = files[url.slice(raw.filingUrl.length)]
    if (file === undefined) throw new Error(`No fixture for ${url}`)
    return file
  }
  return { raw, data, filing, files, get, record }
}

type Fact = { val: number | string; start?: string; end: string; accn: string; form: string; filed: string; fy?: number; fp?: string }

export function companyFactsJson(cik: string, entityName: string, facts: Record<string, Fact[]>): string {
  const gaap = Object.fromEntries(Object.entries(facts).map(([concept, rows]) => [concept, { units: { USD: rows } }]))
  return JSON.stringify({ cik: Number(cik), entityName, facts: { 'us-gaap': gaap } })
}

export function balancedFacts(accn: string, end: string, start: string, filed: string): Record<string, Fact[]> {
  const instant = (val: number) => [{ val, end, accn, form: '10-K', filed, fy: 2025, fp: 'FY' }]
  const duration = (val: number) => [{ val, start, end, accn, form: '10-K', filed, fy: 2025, fp: 'FY' }]
  return {
    Assets: instant(1000), Liabilities: instant(600), StockholdersEquity: instant(400),
    CashAndCashEquivalentsAtCarryingValue: instant(100), CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents: instant(100),
    NetIncomeLoss: duration(50), NetCashProvidedByUsedInOperatingActivities: duration(70),
  }
}

export type Route = string | Response | (() => Response)

export function stubFetch(routes: Record<string, Route>) {
  const original = globalThis.fetch
  const requests: { url: string; accept: string | null; userAgent: string | null; redirect?: RequestRedirect }[] = []
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    const headers = new Headers(init?.headers)
    requests.push({ url, accept: headers.get('accept'), userAgent: headers.get('user-agent'), redirect: init?.redirect })
    const route = routes[url]
    if (route === undefined) return new Response('Not found', { status: 404 })
    if (typeof route === 'string') return new Response(route)
    return typeof route === 'function' ? route() : route
  }
  return { requests, restore: () => { globalThis.fetch = original } }
}
