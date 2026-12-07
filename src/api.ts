import { z } from 'zod'
import { loadCompany } from './data/companies.ts'
import { requestedFiling } from './data/normalize.ts'
import { forms, type AuditReceipt, type Company, type Concept, type TieOutSchedule } from './engine/domain.ts'
import { reclassOptions, scenarios, verifyProposal, type ProposalLedger } from './engine/proposal.ts'
import { buildSchedule, scheduleReceipt } from './engine/tieout.ts'

const ticker = z.string().trim().min(1).max(16).regex(/^[A-Za-z0-9][A-Za-z0-9.-]*$/)
const cik = z.string().regex(/^(?!0+$)\d{1,10}$/)
const form = z.enum(forms).default('10-K')
const live = z.boolean().default(false)
const threshold = z.number().min(0).max(100).refine(value => /^\d+(\.\d{1,2})?$/.test(String(value)),
  'Threshold must have at most two decimal places.').default(10)

export const scheduleInput = z.strictObject({ ticker, form, live, threshold })
export const reportFormat = z.enum(['json', 'csv', 'md'])
const id = z.string().max(128).min(1)
const posting = z.strictObject({
  concept: z.templateLiteral(['us-gaap:', z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,149}$/)]),
  deltaCents: z.string().regex(/^-?\d{1,30}$/),
  accn: z.string().regex(/^\d{10}-\d{2}-\d{6}$/),
  end: z.iso.date(),
  start: z.iso.date().optional(),
})

const proposalFields = {
  scenario: z.enum(scenarios).optional(),
  postings: z.array(posting).min(1).max(8).optional(),
  confirmationToken: id.optional(),
  idempotencyKey: id.optional(),
}
const proposalCheck = (value: { scenario?: string; postings?: unknown; confirmationToken?: string; idempotencyKey?: string }) =>
  !value.scenario || !(value.postings || value.confirmationToken || value.idempotencyKey)

export const perturbInput = scheduleInput.extend(proposalFields).refine(proposalCheck, 'Choose a fault or a confirmable proposal.')
export const companyInput = z.strictObject({ ticker: ticker.optional(), cik: cik.optional(), form, live })
  .refine(input => !!input.ticker !== !!input.cik, 'Supply one ticker or CIK.')
export const mcpScheduleInput = companyInput.safeExtend({ threshold })
export const mcpProposalInput = mcpScheduleInput.safeExtend(proposalFields).refine(proposalCheck, 'Choose a fault or a confirmable proposal.')

type RequestOptions = { ticker?: string; cik?: string; form: z.output<typeof form>; live: boolean }
type ScheduleOptions = RequestOptions & { threshold: number }

export async function companyFor(options: RequestOptions): Promise<Company> {
  const target = options.cik ? { cik: options.cik } : { ticker: options.ticker! }
  return loadCompany(target, options.form, options.live)
}

export async function scheduleFor(options: ScheduleOptions) {
  const company = await companyFor(options)
  const filing = requestedFiling(company, options.form)
  const thresholdBps = Math.round(options.threshold * 100)
  return { company, schedule: buildSchedule(company, filing, thresholdBps) }
}

export interface ScheduleResult {
  schedule: TieOutSchedule
  receipt: AuditReceipt
  reclassAccounts: { concept: Concept; cents: bigint }[]
}

export async function scheduleResult(options: ScheduleOptions): Promise<ScheduleResult> {
  const { company, schedule } = await scheduleFor(options)
  const reclassAccounts = reclassOptions(company, schedule.filing).map(({ concept, cents }) => ({ concept, cents }))
  return { schedule, receipt: await scheduleReceipt(schedule), reclassAccounts }
}

export async function proposalResult(options: z.output<typeof mcpProposalInput>, ledger: ProposalLedger) {
  const { company, schedule } = await scheduleFor(options)
  return verifyProposal(company, schedule, options, ledger)
}
