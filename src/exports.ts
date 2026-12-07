import type { ScheduleResult } from './api.ts'
import type { Figure } from './engine/domain.ts'
import { formatUsd, wireJson } from './engine/money.ts'

const money = (cents?: bigint) => cents === undefined ? 'Unavailable' : formatUsd(cents)
const escapeMarkdown = (value: string) => value.replace(/[|\[\]<>]/g, '\\$&').replace(/\r?\n/g, ' ')
const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`
const range = (start: string | undefined, end: string) => start ? `${start} through ${end}` : end

function links(figure?: Figure): string {
  return figure?.sources.map(point => `[${point.accn}](${point.filingUrl})`).join(', ') ?? 'Unavailable'
}

export function exportPack(result: ScheduleResult, format: 'json' | 'csv' | 'md'): string {
  if (format === 'json') return wireJson(result, 2) + '\n'
  const { schedule, receipt } = result
  const { company, filing, checks, flux, provenance } = schedule
  if (format === 'csv') {
    const rows: unknown[][] = [[
      'section', 'line_item', 'side', 'concept', 'period_start', 'period_end', 'form', 'accession',
      'filed', 'filing_url', 'statement_url', 'source_amount_cents', 'source_amount_usd', 'figure_amount_cents', 'variance_cents',
      'status', 'source', 'fetched_at', 'receipt_sha256',
    ]]
    const append = (section: string, metric: string, side: string, figure: Figure | undefined, variance: bigint | undefined, status: string) => {
      for (const point of figure?.sources ?? [undefined]) {
        rows.push([section, metric, side, point?.concept, point?.start, point?.end, point?.form, point?.accn,
          point?.filed, point?.filingUrl, point?.reportUrl, point?.cents, point && formatUsd(point.cents), figure?.cents, variance, status,
          provenance.source, provenance.fetchedAt, receipt.sha256])
      }
    }
    for (const check of checks) {
      append('Tie-out', check.label, 'left', check.lhs, check.varianceCents, check.status)
      append('Tie-out', check.label, 'right', check.rhs, check.varianceCents, check.status)
      if (check.crossCheck) append('Tie-out', check.label, 'reported total', check.crossCheck, check.varianceCents, check.status)
    }
    for (const comparison of flux.comparisons) {
      for (const row of comparison.rows) {
        append(comparison.basis, row.metric, 'current', row.current, row.deltaCents, row.cutoff)
        append(comparison.basis, row.metric, 'prior', row.prior, row.deltaCents, row.cutoff)
      }
    }
    return rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'
  }
  const md = [
    `# ${escapeMarkdown(company.entityName)} close tie-out`, '',
    `[${filing.form} filed ${filing.filed}](${filing.filingUrl}) · Period ended ${filing.end} · Accession ${filing.accn}`, '',
    `[SEC Company Facts](${provenance.sourceUrl}) collected ${provenance.fetchedAt} (${provenance.source}).`, '',
    `Schedule SHA-256 \`${receipt.sha256}\`.`, '',
    '## Three-statement tie-out', '',
    '| Check | Reported | Compared | Variance | Verdict |',
    '| --- | ---: | ---: | ---: | --- |',
    ...checks.map(check => `| ${check.label} | ${money(check.lhs?.cents)} | ${money(check.rhs?.cents)} | ${money(check.varianceCents)} | ${check.status} |`),
  ]
  for (const check of checks) {
    md.push('', `### ${check.label}`, '', check.note, '',
      '| Line | Concept | Period | Amount | SEC evidence |', '| --- | --- | --- | ---: | --- |')
    for (const item of [check.lhs, check.rhs, check.crossCheck]) {
      for (const point of item?.sources ?? []) {
        md.push(`| ${escapeMarkdown(item!.label)} | \`${point.concept}\` | ${range(point.start, point.end)} | ${money(point.cents)} | [${point.accn}](${point.filingUrl})${point.reportUrl ? ` · [Statement row](${point.reportUrl})` : ''} |`)
      }
    }
  }
  for (const comparison of flux.comparisons) {
    md.push('', `## ${comparison.basis} flux · ${flux.thresholdBps / 100}% materiality`, '',
      '| Metric | Current | Prior | Delta | Cutoff | Material |', '| --- | ---: | ---: | ---: | --- | --- |',
      ...comparison.rows.map(row => `| ${row.metric} | ${money(row.current?.cents)} · ${links(row.current)} | ${money(row.prior?.cents)} · ${links(row.prior)} | ${money(row.deltaCents)} | ${row.cutoff} | ${row.material === undefined ? 'Unavailable' : row.material ? 'Yes' : 'No'} |`))
  }
  return md.join('\n') + '\n'
}
