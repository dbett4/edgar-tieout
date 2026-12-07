import { ZodError } from 'zod'
import { perturbInput, proposalResult, reportFormat, scheduleInput, scheduleResult } from './api.ts'
import { LookupError } from './data/companies.ts'
import { flagships } from './data/flagships.ts'
import { wireJson } from './engine/money.ts'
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

function send(body: string, type: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...security, 'Content-Type': type, ...headers } })
}

const json = (value: unknown, status = 200) => send(wireJson(value), 'application/json; charset=utf-8', status)
const errorResponse = (error: string, status: number) => json({ error }, status)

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
      return send(page(JSON.parse(wireJson(result))), 'text/html; charset=utf-8', 200, { 'Cache-Control': 'public, max-age=300' })
    }
    case '/assets/app.css':
      return send(__CSS__, 'text/css; charset=utf-8', 200, { 'Cache-Control': 'public, max-age=300' })
    case '/assets/app.js':
      return send(__CLIENT__, 'application/javascript; charset=utf-8', 200, { 'Cache-Control': 'public, max-age=300' })
    case '/api/health':
      return json({ status: 'ok', application, version, tickers: flagships.map(entry => entry.ticker) })
    case '/api/tickers':
      return json({ tickers: flagships })
    case '/api/tieout':
      return json(await scheduleResult(query(url)))
    case '/api/export': {
      const options = query(url)
      const format = reportFormat.parse(url.searchParams.get('format') ?? 'json')
      const type = { json: 'application/json', csv: 'text/csv', md: 'text/markdown' }[format]
      const output = await scheduleResult(options)
      const ticker = options.ticker.toUpperCase()
      return send(exportPack(output, format), type + '; charset=utf-8', 200, {
        'Content-Disposition': `attachment; filename="${ticker}-${options.form}-${output.schedule.filing.end}.${format}"`,
      })
    }
    default:
      return errorResponse('Route not found.', 404)
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    try {
      if (request.method === 'GET' && url.pathname !== '/api/perturb') return await get(url)
      if (request.method === 'POST' && url.pathname === '/api/perturb') {
        const body = await request.text()
        if (body.length > 16384) return errorResponse('Proposal body exceeds 16 KB.', 413)
        return json(await proposalResult(perturbInput.parse(JSON.parse(body))))
      }
      return new Response(null, { status: 405, headers: { ...security, Allow: url.pathname === '/api/perturb' ? 'POST' : 'GET' } })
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
