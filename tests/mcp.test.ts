import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

test('MCP stdio tools return real SEC evidence and verify confirmation replay', async t => {
  const client = new Client({ name: 'edgar-test', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../dist/mcp/server.js', import.meta.url))],
  })
  t.after(() => client.close())
  await client.connect(transport)
  const tools = await client.listTools()
  assert.deepEqual(tools.tools.map(tool => tool.name), [
    'lookup_company_facts', 'run_three_statement_tieout', 'analyze_period_flux', 'verify_proposed_adjustment',
  ])
  const lookup = await client.callTool({ name: 'lookup_company_facts', arguments: { cik: '320193' } })
  assert.ok(!lookup.isError, JSON.stringify(lookup))
  assert.match(JSON.stringify(lookup.structuredContent), /"concept":"us-gaap:Assets"/)
  assert.match(JSON.stringify(lookup.structuredContent), /"source":"verified-sec-snapshot"/)
  const invalid = await client.callTool({ name: 'lookup_company_facts', arguments: { ticker: 'AAPL', cik: '320193' } })
  assert.equal(invalid.isError, true)
  const tie = await client.callTool({ name: 'run_three_statement_tieout', arguments: { ticker: 'DDOG' } })
  assert.ok(!tie.isError, JSON.stringify(tie))
  const wire = JSON.stringify(tie.structuredContent)
  assert.equal((wire.match(/"varianceCents":"0"/g) ?? []).length, 3)
  assert.match(wire, /us-gaap:ProfitLoss/)
  const flux = await client.callTool({ name: 'analyze_period_flux', arguments: { ticker: 'INTU', form: '10-Q', threshold: 12 } })
  assert.ok(!flux.isError, JSON.stringify(flux))
  assert.match(JSON.stringify(flux.structuredContent), /"thresholdBps":1200/)
  assert.match(JSON.stringify(flux.structuredContent), /"basis":"QoQ"/)
  const name = 'verify_proposed_adjustment'
  const rejected = await client.callTool({ name, arguments: { ticker: 'AAPL', scenario: 'null_coerced_to_zero' } })
  assert.equal((rejected.structuredContent as Record<string, unknown>)?.code, 'MISSING_FACT_COERCED_TO_ZERO')
  const preview = await client.callTool({ name, arguments: { ticker: 'AAPL' } })
  const pending = preview.structuredContent as Record<string, unknown>
  assert.equal(pending?.status, 'AWAITING_CONFIRMATION')
  const arguments_ = { ticker: 'AAPL', confirmationToken: pending.confirmationToken,
    idempotencyKey: pending.idempotencyKey }
  const committed = await client.callTool({ name, arguments: arguments_ })
  assert.equal((committed.structuredContent as Record<string, unknown>)?.status, 'COMMITTED')
  assert.deepEqual((await client.callTool({ name, arguments: arguments_ })).structuredContent, committed.structuredContent)
})
