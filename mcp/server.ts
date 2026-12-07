import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  companyFor, companyInput, mcpProposalInput, mcpScheduleInput, proposalResult, scheduleFor,
} from '../src/api.ts'
import { ConfirmationLedger } from '../src/engine/ledger.ts'
import { toWire, wireJson } from '../src/engine/money.ts'
import type { Committed } from '../src/engine/proposal.ts'
import { scheduleReceipt } from '../src/engine/tieout.ts'

const server = new McpServer({ name: 'edgar-tieout', version: '1.0.0' })
const ledger = new ConfirmationLedger<Committed>(process.env.EDGAR_CONFIRMATION_SECRET)

async function result<T extends object>(get: () => Promise<T>) {
  try {
    const value = await get()
    return { content: [{ type: 'text' as const, text: wireJson(value) }], structuredContent: toWire(value) }
  } catch (error) {
    return { isError: true, content: [{ type: 'text' as const,
      text: error instanceof Error ? error.message : 'SEC evidence lookup failed.' }] }
  }
}

server.registerTool('lookup_company_facts', {
  description: 'Return the USD XBRL facts the tie-out engine reads (balance sheet totals, cash, restricted cash, net income, revenue, operating income, operating cash flow, and reclassifiable current assets) for up to three recent 10-K and eight recent 10-Q filings, with SEC provenance. Look up by ticker or CIK. Uses the bundled snapshot for the seven flagship filers unless live is true.',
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
  description: 'Preview a balanced reclassification between current asset accounts, confirm it with the issued HMAC token and idempotency key, replay it idempotently, or run one of four deterministic close fault scenarios.',
  inputSchema: mcpProposalInput,
}, args => result(async () => proposalResult(args, ledger)))

await server.connect(new StdioServerTransport())
