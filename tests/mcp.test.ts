import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'

const point = z.object({ concept: z.string(), cents: z.string(), accn: z.string() })
const companySchema = z.object({ cik: z.string(), provenance: z.object({ source: z.string() }), facts: z.array(point) })
const tieSchema = z.object({
  checks: z.array(z.object({ id: z.string(), status: z.string(), varianceCents: z.string(), rhs: z.object({ sources: z.array(point) }) })),
  receipt: z.object({ sha256: z.string() }),
})
const fluxSchema = z.object({ thresholdBps: z.number(), comparisons: z.array(z.object({ basis: z.string() })) })
const decisionSchema = z.object({
  status: z.string(), code: z.string(),
  confirmationToken: z.string().optional(), idempotencyKey: z.string().optional(),
  receipt: z.object({ sha256: z.string() }).optional(),
})
const textSchema = z.object({ content: z.array(z.object({ type: z.literal('text'), text: z.string() })) })

test('MCP stdio tools return SEC evidence, reject bad input, and replay confirmed commits', async t => {
  const client = new Client({ name: 'edgar-test', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../dist/mcp/server.js', import.meta.url))],
  })
  t.after(() => client.close())
  await client.connect(transport)
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name), [
    'lookup_company_facts', 'run_three_statement_tieout', 'analyze_period_flux', 'verify_proposed_adjustment',
  ])
  assert.match(tools[0].description ?? '', /three recent 10-K and eight recent 10-Q filings/)

  const lookup = await client.callTool({ name: 'lookup_company_facts', arguments: { cik: '320193' } })
  assert.ok(!lookup.isError, JSON.stringify(lookup))
  const company = companySchema.parse(lookup.structuredContent)
  assert.equal(company.cik, '0000320193')
  assert.equal(company.provenance.source, 'bundled-sec-snapshot')
  assert.ok(company.facts.some(fact => fact.concept === 'us-gaap:Assets'))

  const tie = tieSchema.parse((await client.callTool({ name: 'run_three_statement_tieout', arguments: { ticker: 'DDOG' } })).structuredContent)
  assert.deepEqual(tie.checks.map(check => [check.status, check.varianceCents]), [['TIED', '0'], ['TIED', '0'], ['TIED', '0']])
  assert.ok(tie.checks[2].rhs.sources.some(source => source.concept === 'us-gaap:ProfitLoss'))
  assert.match(tie.receipt.sha256, /^[a-f0-9]{64}$/)

  const flux = fluxSchema.parse((await client.callTool({ name: 'analyze_period_flux', arguments: { ticker: 'INTU', form: '10-Q', threshold: 12 } })).structuredContent)
  assert.equal(flux.thresholdBps, 1200)
  assert.deepEqual(flux.comparisons.map(item => item.basis), ['YoY quarter', 'QoQ'])

  const name = 'verify_proposed_adjustment'
  const verify = async (args: Record<string, unknown>) => decisionSchema.parse((await client.callTool({ name, arguments: args })).structuredContent)
  assert.equal((await verify({ ticker: 'AAPL', scenario: 'null_coerced_to_zero' })).code, 'MISSING_FACT_COERCED_TO_ZERO')
  const preview = await verify({ ticker: 'AAPL' })
  assert.equal(preview.status, 'AWAITING_CONFIRMATION')
  const confirm = { ticker: 'AAPL', confirmationToken: preview.confirmationToken, idempotencyKey: preview.idempotencyKey }
  const committed = await verify(confirm)
  assert.equal(committed.status, 'COMMITTED')
  const replay = await verify(confirm)
  assert.deepEqual([replay.status, replay.receipt], ['REPLAYED_IDEMPOTENT', committed.receipt])
  assert.equal((await verify({ ...confirm, confirmationToken: 'v1.forged' })).code, 'CONFIRMATION_MISMATCH')

  const failures = [
    { name: 'lookup_company_facts', arguments: { ticker: 'AAPL', cik: '320193' } },
    { name: 'run_three_statement_tieout', arguments: { ticker: 'AAPL', form: '8-K' } },
    { name, arguments: { ticker: 'AAPL', scenario: 'null_coerced_to_zero', confirmationToken: 'x' } },
  ]
  for (const failure of failures) {
    const response = await client.callTool(failure)
    assert.equal(response.isError, true, failure.name)
    assert.ok(textSchema.parse(response).content[0].text.length > 0)
  }
})
