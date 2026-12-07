import type { verifyProposal, Scenario } from '../engine/proposal.ts'
import { h, price, results, type View, type Wire } from './render.ts'

const select = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const ticker = select<HTMLInputElement>('#ticker')
const form = select<HTMLSelectElement>('#form')
const live = select<HTMLInputElement>('#live')
const notice = select('#notice')
const mainResults = select('#results')
const proposal = select('#proposal-result')
type Decision = Wire<Awaited<ReturnType<typeof verifyProposal>>>
type ScenarioChoice = Scenario | 'balanced'

let selection = { ticker: 'AAPL', form: '10-K', live: false, threshold: 10 }
let selectionRequest: AbortController | undefined
let proposalRequest: AbortController | undefined
let previousReceipt: string | undefined

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const value = await response.json()
  if (!response.ok) throw new Error(value.error ?? 'Unable to load SEC evidence.')
  return value as T
}

function message(text = '') {
  notice.textContent = text
  notice.hidden = !text
}

function params(value: typeof selection) {
  return new URLSearchParams({ ticker: value.ticker, form: value.form,
    live: value.live ? '1' : '0', threshold: String(value.threshold) })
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
    proposalRequest?.abort()
    proposal.ariaBusy = 'false'
    previousReceipt = undefined
    proposal.innerHTML = '<p class="muted">Select a scenario to test an adjustment against this filing.</p>'
    select('#proposal-lab').querySelectorAll<HTMLButtonElement>('[data-scenario]').forEach(btn => btn.setAttribute('aria-pressed', 'false'))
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

function decisionMarkup(decision: Decision, replay: boolean): string {
  const status = decision.status.replaceAll('_', ' ')
  const pass = decision.status === 'COMMITTED'
  const ready = decision.status === 'AWAITING_CONFIRMATION'
  return `<div class="lab-columns">
    <div class="naive"><h3>Naive LLM proposal</h3><p>${h(decision.naive ?? 'Reclassify the two reported balances and mark the workpaper complete.')}</p></div>
    <div class="decision"><h3>Deterministic contract + read-back</h3>
      <p class="decision-status ${pass ? 'pass' : ready ? 'material' : 'warn'}">${h(status)} <code>${h(decision.code)}</code></p>
      <p>${h(decision.detail)}</p>
      ${decision.findings.map(item => `<div class="finding"><code>${h(item.concept)}</code><p>${h(item.detail)}</p>
        <span class="state warn">${h(item.code)}</span>
        ${item.proposedCents === undefined ? '' : `<strong>Proposed ${price(item.proposedCents)}</strong>`}
        ${item.varianceCents === undefined ? '' : `<strong>Variance ${price(item.varianceCents)}</strong>`}
        ${item.evidence ? `<a href="${h(item.evidence.filingUrl)}" target="_blank" rel="noopener">${h(item.evidence.accn)} · ${h(item.evidence.end)}</a>` : ''}
      </div>`).join('')}
      ${decision.lines?.map(line => `<div class="finding"><code>${h(line.before.concept)}</code>
        <p class="mono">${price(line.before.cents)} → <strong>${price(line.afterCents)}</strong></p>
        <span class="mono">Change ${price(line.deltaCents)}</span>
        <a href="${h(line.before.filingUrl)}" target="_blank" rel="noopener">${h(line.before.accn)}</a>
      </div>`).join('') ?? ''}
      ${decision.beforeTotalCents !== undefined ? `<p class="mono">Account sum ${price(decision.beforeTotalCents)} → ${price(decision.afterTotalCents)}</p>` : ''}
      ${decision.confirmationToken ? `<details class="tokens"><summary>Confirmation token and idempotency key</summary><code>${h(decision.confirmationToken)}</code><code>${h(decision.idempotencyKey)}</code></details>` : ''}
      ${decision.receipt ? `<div class="receipt"><span>${pass ? 'Read-back' : 'Rejection'} SHA-256</span><code>${h(decision.receipt.sha256)}</code></div>` : ''}
      ${decision.status === 'BLOCKED' ? '<p class="muted mono">Confirmation unavailable</p>' : ''}
      ${ready || pass ? `<button id="confirm" type="button" class="accent">${ready ? 'Confirm adjustment' : 'Replay same request'}</button>` : ''}
      ${replay ? '<p class="pass mono">Replay returned the same read-back receipt.</p>' : ''}
    </div>
  </div>`
}

async function runProposal(scenario: ScenarioChoice, gate?: { confirmationToken: string; idempotencyKey: string }) {
  proposalRequest?.abort()
  const controller = new AbortController()
  proposalRequest = controller
  proposal.ariaBusy = 'true'
  if (!gate) previousReceipt = undefined
  proposal.innerHTML = '<p class="muted">Verifying proposal…</p>'
  try {
    const payload = { ...selection, ...(scenario === 'balanced' ? gate : { scenario }) }
    const decision = await call<Decision>('/api/perturb', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal,
    })
    const replay = decision.status === 'COMMITTED' && previousReceipt === decision.receipt?.sha256
    previousReceipt = decision.receipt?.sha256
    proposal.innerHTML = decisionMarkup(decision, replay)
    const confirm = proposal.querySelector<HTMLButtonElement>('#confirm')
    if (confirm && decision.confirmationToken && decision.idempotencyKey) {
      const { confirmationToken, idempotencyKey } = decision
      confirm.addEventListener('click', () => void runProposal('balanced', { confirmationToken, idempotencyKey }))
    }
  } catch (error) {
    if (!controller.signal.aborted) proposal.textContent = error instanceof Error ? error.message : 'Proposal failed.'
  } finally {
    if (proposalRequest === controller) proposal.ariaBusy = 'false'
  }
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
  if ((event.target as HTMLElement).id !== 'threshold-form') return
  event.preventDefault()
  void load({ ...selection, threshold: Number(select<HTMLInputElement>('#threshold').value) })
})
document.querySelectorAll<HTMLButtonElement>('[data-scenario]').forEach(button => {
  button.addEventListener('click', () => {
    document.querySelectorAll('[data-scenario]').forEach(candidate => candidate.setAttribute('aria-pressed', String(candidate === button)))
    void runProposal(button.dataset.scenario as ScenarioChoice)
  })
})
