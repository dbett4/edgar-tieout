import { ZodError } from 'zod'
import { perturbInput, proposalResult, reportFormat, scheduleInput, scheduleResult, type ScheduleResult } from './api.ts'
import { LookupError } from './data/companies.ts'
import { flagships } from './data/flagships.ts'
import { ConfirmationLedger } from './engine/ledger.ts'
import { toWire, wireJson } from './engine/money.ts'
import type { Committed } from './engine/proposal.ts'
import { exportPack } from './exports.ts'
import { page } from './web/render.ts'

declare const __CLIENT__: string
declare const __CSS__: string
const application = 'edgar-tieout'
const version = '1.0.0'
const security = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
}
const assetCache = { 'Cache-Control': 'public, max-age=300' }
const liveCache = { 'Cache-Control': 'public, max-age=300, s-maxage=600' }
const getRoutes = new Set(['/', '/assets/app.css', '/assets/app.js', '/api/health', '/api/tickers', '/api/tieout', '/api/export'])

interface Env {
  CONFIRMATION_SECRET?: string
}

let ledger: ConfirmationLedger<Committed> | undefined

function send(body: string, type: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...security, 'Content-Type': type, ...headers } })
}

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  send(wireJson(value), 'application/json; charset=utf-8', status, headers)
const errorResponse = (error: string, status: number) => json({ error }, status)
const methodNotAllowed = (allow: string) => new Response(null, { status: 405, headers: { ...security, Allow: allow } })
const cacheFor = (result: ScheduleResult) => result.schedule.provenance.source === 'live-sec-edgar' ? liveCache : {}

function query(url: URL) {
  const get = (field: string) => url.searchParams.get(field) ?? undefined
  const live = get('live')
  const threshold = get('threshold')
  return scheduleInput.parse({
    ticker: get('ticker') ?? 'AAPL', form: get('form'),
    live: live === '0' ? false : live === '1' ? true : live,
    threshold: threshold && /^(?:\d{1,3})(?:\.\d{1,2})?$/.test(threshold) ? Number(threshold) : threshold,
  })
}

async function get(url: URL): Promise<Response> {
  switch (url.pathname) {
    case '/': {
      const result = await scheduleResult({ ticker: 'AAPL', form: '10-K', live: false, threshold: 10 })
      return send(page(toWire(result)), 'text/html; charset=utf-8', 200, assetCache)
    }
    case '/assets/app.css':
      return send(__CSS__, 'text/css; charset=utf-8', 200, assetCache)
    case '/assets/app.js':
      return send(__CLIENT__, 'application/javascript; charset=utf-8', 200, assetCache)
    case '/api/health':
      return json({ status: 'ok', application, version, tickers: flagships.map(entry => entry.ticker) })
    case '/api/tickers':
      return json({ tickers: flagships })
    case '/api/tieout': {
      const result = await scheduleResult(query(url))
      return json(result, 200, cacheFor(result))
    }
    case '/api/export': {
      const options = query(url)
      const format = reportFormat.parse(url.searchParams.get('format') ?? 'json')
      const type = { json: 'application/json', csv: 'text/csv', md: 'text/markdown' }[format]
      const output = await scheduleResult(options)
      return send(exportPack(output, format), type + '; charset=utf-8', 200, {
        ...cacheFor(output),
        'Content-Disposition': `attachment; filename="${options.ticker.toUpperCase()}-${options.form}-${output.schedule.filing.end}.${format}"`,
      })
    }
    default:
      return errorResponse('Route not found.', 404)
  }
}

async function route(request: Request, url: URL, env: Env): Promise<Response> {
  if (url.pathname === '/api/perturb') {
    if (request.method !== 'POST') return methodNotAllowed('POST')
    const body = await request.text()
    if (body.length > 16384) return errorResponse('Proposal body exceeds 16 KB.', 413)
    ledger ??= new ConfirmationLedger(env.CONFIRMATION_SECRET)
    return json(await proposalResult(perturbInput.parse(JSON.parse(body)), ledger))
  }
  if (!getRoutes.has(url.pathname)) return errorResponse('Route not found.', 404)
  if (request.method === 'HEAD') {
    const response = await get(url)
    return new Response(null, { status: response.status, headers: response.headers })
  }
  if (request.method !== 'GET') return methodNotAllowed('GET, HEAD')
  return get(url)
}

export default {
  async fetch(request: Request, env: Env = {}): Promise<Response> {
    const url = new URL(request.url)
    try {
      return await route(request, url, env)
    } catch (error) {
      if (error instanceof ZodError) {
        return json({ error: 'Invalid request.', issues: error.issues.map(issue => ({ field: issue.path.join('.'), detail: issue.message })) }, 400)
      }
      if (error instanceof SyntaxError) return errorResponse('Invalid JSON request.', 400)
      if (error instanceof LookupError) return errorResponse(error.message, error.status)
      if (error instanceof RangeError) return errorResponse(error.message, 422)
      console.error('edgar-tieout request failed', url.pathname, error)
      return errorResponse('The audit request failed.', 500)
    }
  },
}
