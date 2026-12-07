import type { Concept } from '../engine/domain.ts'
import { scenarios, type Decision, type Posting, type Scenario } from '../engine/proposal.ts'
import { formatUsd, toCents, type Wire } from '../engine/money.ts'
import { h, price, reclassEditor, results, type View } from './render.ts'

const select = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const ticker = select<HTMLInputElement>('#ticker')
const form = select<HTMLSelectElement>('#form')
const live = select<HTMLInputElement>('#live')
const notice = select('#notice')
const mainResults = select('#results')
const editor = select('#reclass-editor')
const proposal = select('#proposal-result')
const idle = '<p class="muted">Run a fault scenario or preview a reclassification for this filing.</p>'
type WireDecision = Wire<Decision>
type Action = { scenario: Scenario } | { postings: Posting[]; confirmationToken?: string; idempotencyKey?: string }

let selection = { ticker: 'AAPL', form: '10-K', live: false, threshold: 10 }
let selectionRequest: AbortController | undefined
let proposalRequest: AbortController | undefined

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const value = await response.json()
  if (!response.ok) throw new Error(value.error ?? 'Unable to load SEC evidence.')
  return value
}

function message(text = '') {
  notice.textContent = text
  notice.hidden = !text
}

function params(value: typeof selection) {
  return new URLSearchParams({ ticker: value.ticker, form: value.form,
    live: value.live ? '1' : '0', threshold: String(value.threshold) })
}

function resetLab() {
  proposalRequest?.abort()
  proposal.ariaBusy = 'false'
  proposal.innerHTML = idle
  document.querySelectorAll('[data-scenario]').forEach(button => button.setAttribute('aria-pressed', 'false'))
}

function reflectSelection() {
  ticker.value = selection.ticker
  form.value = selection.form
  live.checked = selection.live
  document.querySelectorAll<HTMLButtonElement>('[data-ticker]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.ticker === selection.ticker))
  })
  document.querySelectorAll<HTMLAnchorElement>('[data-export]').forEach(link => {
    const query = params(selection)
    query.set('format', link.dataset.export!)
    link.href = '/api/export?' + query
  })
}

async function load(next: typeof selection) {
  selectionRequest?.abort()
  const controller = new AbortController()
  selectionRequest = controller
  mainResults.ariaBusy = 'true'
  message('Loading SEC filing evidence…')
  try {
    const data = await call<View>('/api/tieout?' + params(next), { signal: controller.signal })
    selection = { ...next, ticker: data.schedule.company.ticker ?? next.ticker }
    mainResults.innerHTML = results(data)
    editor.innerHTML = reclassEditor(data)
    resetLab()
    reflectSelection()
    message()
  } catch (error) {
    if (!controller.signal.aborted) {
      message(error instanceof Error ? error.message : 'Unable to load SEC filing evidence.')
      form.value = selection.form
      live.checked = selection.live
    }
  } finally {
    if (selectionRequest === controller) mainResults.ariaBusy = 'false'
  }
}

function proposalMarkup(decision: WireDecision): string {
  if (decision.status === 'BLOCKED' && decision.unguarded) {
    return `<h3>Unguarded close proposal</h3><p>${h(decision.unguarded)}</p>`
  }
  if (decision.status === 'BLOCKED') return '<h3>Proposed entry</h3><p>The submitted postings failed validation before any balance changed.</p>'
  return `<h3>Proposed reclassification</h3>${decision.lines.map(line =>
    `<p class="mono">${h(line.before.concept)} ${BigInt(line.deltaCents) < 0n ? 'credit' : 'debit'} ${price(line.deltaCents.replace('-', ''))}</p>`).join('')}`
}

function findingsMarkup(decision: WireDecision): string {
  if (decision.status !== 'BLOCKED') return ''
  return decision.findings.map(item => `<div class="finding"><code>${h(item.concept)}</code><p>${h(item.detail)}</p>
    <span class="state warn">${h(item.code)}</span>
    ${item.proposedCents === undefined ? '' : `<strong>Proposed ${price(item.proposedCents)}</strong>`}
    ${item.varianceCents === undefined ? '' : `<strong>Variance ${price(item.varianceCents)}</strong>`}
    ${item.evidence ? `<a href="${h(item.evidence.filingUrl)}" target="_blank" rel="noopener">${h(item.evidence.accn)} · ${h(item.evidence.end)}</a>` : ''}
  </div>`).join('')
}

function reclassMarkup(decision: WireDecision): string {
  if (decision.status === 'BLOCKED') return '<p class="muted mono">Confirmation unavailable</p>'
  const next = decision.status === 'AWAITING_CONFIRMATION'
    ? '<button id="lab-next" type="button" class="accent">Confirm reclassification</button>'
    : '<button id="lab-next" type="button">Replay with same idempotency key</button>'
  return `${decision.lines.map(line => `<div class="finding"><code>${h(line.before.concept)}</code>
      <p class="mono">${price(line.before.cents)} to <strong>${price(line.afterCents)}</strong></p>
      <span class="mono">Change ${price(line.deltaCents)}</span>
      <a href="${h(line.before.filingUrl)}" target="_blank" rel="noopener">${h(line.before.accn)}</a>
    </div>`).join('')}
    <p class="mono">Account sum ${price(decision.beforeTotalCents)} to ${price(decision.afterTotalCents)}</p>
    <details class="tokens"><summary>Confirmation token and idempotency key</summary>
      <code>${h(decision.confirmationToken)}</code><code>${h(decision.idempotencyKey)}</code></details>
    ${decision.status === 'AWAITING_CONFIRMATION' ? '' : `<div class="receipt"><span>Commit SHA-256</span><code>${h(decision.receipt.sha256)}</code></div>`}
    ${decision.status === 'REPLAYED_IDEMPOTENT' ? '<p class="pass mono">Replay returned the original commit receipt. Nothing new was posted.</p>' : ''}
    ${next}`
}

function decisionMarkup(decision: WireDecision): string {
  const tone = decision.status === 'BLOCKED' ? 'warn' : decision.status === 'AWAITING_CONFIRMATION' ? 'material' : 'pass'
  return `<div class="lab-columns">
    <div class="unguarded">${proposalMarkup(decision)}</div>
    <div class="decision"><h3>Deterministic verification contract</h3>
      <p class="decision-status ${tone}">${h(decision.status.replaceAll('_', ' '))} <code>${h(decision.code)}</code></p>
      <p>${h(decision.detail)}</p>
      ${findingsMarkup(decision)}
      ${decision.status === 'BLOCKED' ? `<div class="receipt"><span>Rejection SHA-256</span><code>${h(decision.receipt.sha256)}</code></div>` : ''}
      ${reclassMarkup(decision)}
    </div>
  </div>`
}

async function runProposal(action: Action) {
  proposalRequest?.abort()
  const controller = new AbortController()
  proposalRequest = controller
  proposal.ariaBusy = 'true'
  proposal.innerHTML = '<p class="muted">Verifying proposal…</p>'
  try {
    const decision = await call<WireDecision>('/api/perturb', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...selection, ...action }), signal: controller.signal,
    })
    proposal.innerHTML = decisionMarkup(decision)
    if (decision.status !== 'BLOCKED' && 'postings' in action) {
      const { confirmationToken, idempotencyKey } = decision
      proposal.querySelector('#lab-next')?.addEventListener('click', () =>
        void runProposal({ postings: action.postings, confirmationToken, idempotencyKey }))
    }
  } catch (error) {
    if (!controller.signal.aborted) proposal.textContent = error instanceof Error ? error.message : 'Proposal failed.'
  } finally {
    if (proposalRequest === controller) proposal.ariaBusy = 'false'
  }
}

const isConcept = (value: string): value is Concept => value.startsWith('us-gaap:')

function amountCents(text: string): bigint | undefined {
  const plain = text.replace(/[$,\s]/g, '')
  if (/^\d+(\.\d{1,2})?$/.test(plain)) return toCents(plain)
}

select('#lookup').addEventListener('submit', event => {
  event.preventDefault()
  void load({ ...selection, ticker: ticker.value.trim().toUpperCase(), form: form.value, live: live.checked })
})

document.querySelectorAll<HTMLButtonElement>('[data-ticker]').forEach(button => {
  button.addEventListener('click', () => void load({ ...selection, ticker: button.dataset.ticker!, form: form.value, live: live.checked }))
})
form.addEventListener('change', () => void load({ ...selection, form: form.value, live: live.checked }))
live.addEventListener('change', () => void load({ ...selection, live: live.checked }))
mainResults.addEventListener('submit', event => {
  if (!(event.target instanceof HTMLFormElement) || event.target.id !== 'threshold-form') return
  event.preventDefault()
  void load({ ...selection, threshold: Number(select<HTMLInputElement>('#threshold').value) })
})
document.querySelectorAll<HTMLButtonElement>('[data-scenario]').forEach(button => {
  button.addEventListener('click', () => {
    const scenario = scenarios.find(item => item === button.dataset.scenario)
    if (!scenario) return
    document.querySelectorAll('[data-scenario]').forEach(candidate => candidate.setAttribute('aria-pressed', String(candidate === button)))
    void runProposal({ scenario })
  })
})
editor.addEventListener('submit', event => {
  if (!(event.target instanceof HTMLFormElement)) return
  event.preventDefault()
  const fields = new FormData(event.target)
  const { accn, end } = event.target.dataset
  const source = String(fields.get('source'))
  const target = String(fields.get('target'))
  const cents = amountCents(String(fields.get('amount')))
  if (!isConcept(source) || !isConcept(target)) return
  if (!accn || !end || cents === undefined || cents === 0n) {
    proposal.innerHTML = '<p class="warn">Enter a positive USD amount with at most two decimal places, such as $250,000.00.</p>'
    return
  }
  if (source === target) {
    proposal.innerHTML = '<p class="warn">Choose two different accounts.</p>'
    return
  }
  document.querySelectorAll('[data-scenario]').forEach(button => button.setAttribute('aria-pressed', 'false'))
  const posting = (concept: Concept, deltaCents: bigint) => ({ concept, accn, end, deltaCents: deltaCents.toString() })
  proposal.innerHTML = `<p class="muted">Previewing ${formatUsd(cents)}…</p>`
  void runProposal({ postings: [posting(source, -cents), posting(target, cents)] })
})
