import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { scheduleFor } from '../src/api.ts'
import { formatUsd } from '../src/engine/money.ts'

const defaults = ['ORCL', 'SNOW', 'CRM', 'WMT', 'UBER', 'TSLA', 'META', 'JNJ', 'NOW', 'V', 'AAPL', 'WK']
const offline = process.argv.includes('--offline')
const tickers = process.argv.slice(2).filter(arg => !arg.startsWith('--'))
const cacheDir = new URL('../.cache/sec/', import.meta.url)
const realFetch = globalThis.fetch

globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input)
  const file = new URL(url.replace(/[^\w.-]/g, '_'), cacheDir)
  if (offline) return new Response(await readFile(file))
  const response = await realFetch(input, init)
  if (response.ok) {
    await mkdir(cacheDir, { recursive: true })
    await writeFile(file, Buffer.from(await response.clone().arrayBuffer()))
  }
  return response
}

const rows = []
for (const ticker of tickers.length ? tickers : defaults) {
  try {
    const { schedule } = await scheduleFor({ ticker, form: '10-K', threshold: 10, live: true })
    const checks = schedule.checks.map(check => `${check.status} ${check.code}${check.varianceCents ? ` ${formatUsd(check.varianceCents)}` : ''}`)
    rows.push({ ticker, end: schedule.filing.end, source: schedule.provenance.source, fallback: schedule.provenance.fallbackReason, checks })
  } catch (error) {
    rows.push({ ticker, error: error instanceof Error ? error.message : String(error) })
  }
}
console.log(JSON.stringify(rows, null, 2))
