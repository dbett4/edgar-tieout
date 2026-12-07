import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  companyFor, companyInput, mcpProposalInput, mcpScheduleInput, proposalResult, scheduleFor,
} from '../src/api.ts'
import { scheduleReceipt } from '../src/engine/tieout.ts'
import { wireJson } from '../src/engine/money.ts'

const server = new McpServer({ name: 'edgar-tieout', version: '1.0.0' })

async function result(get: () => Promise<object>) {
  try {
    const value = await get()
    const text = wireJson(value)
    return { content: [{ type: 'text' as const, text }], structuredContent: JSON.parse(text) }
  } catch (error) {
    return { isError: true, content: [{ type: 'text' as const,
      text: error instanceof Error ? error.message : 'SEC evidence lookup failed.' }] }
  }
}

server.registerTool('lookup_company_facts', {
  description: 'Read exact USD XBRL facts and SEC provenance by ticker or CIK.',
  inputSchema: companyInput,
}, args => result(async () => companyFor(args)))

server.registerTool('run_three_statement_tieout', {
  description: 'Tie the balance sheet, ending cash, and net income with integer-cent arithmetic.',
  inputSchema: mcpScheduleInput,
}, args => result(async () => {
  const { schedule } = await scheduleFor(args)
  return { company: schedule.company, filing: schedule.filing, provenance: schedule.provenance,
    checks: schedule.checks, receipt: await scheduleReceipt(schedule) }
}))

server.registerTool('analyze_period_flux', {
  description: 'Compare annual or quarterly SEC filings with configurable percentage materiality and fiscal cutoffs.',
  inputSchema: mcpScheduleInput,
}, args => result(async () => {
  const { schedule } = await scheduleFor(args)
  return { company: schedule.company, filing: schedule.filing, provenance: schedule.provenance, ...schedule.flux }
}))

server.registerTool('verify_proposed_adjustment', {
  description: 'Preview a simulated close adjustment, confirm it with the issued token and idempotency key, or test a known fault.',
  inputSchema: mcpProposalInput,
}, args => result(async () => proposalResult(args)))

await server.connect(new StdioServerTransport())
