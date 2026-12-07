import { rename, writeFile } from 'node:fs/promises'
import { tag } from '../src/engine/concepts.ts'
import { forms } from '../src/engine/domain.ts'
import { flagships } from '../src/data/flagships.ts'
import { exactSecJson, factsUrl, filingsFrom, normalizeSec } from '../src/data/normalize.ts'
import { fetchStatements, secText, statementsComplete } from '../src/data/reports.ts'

function recentFilings(data) {
  const filings = filingsFrom(data.cik, data.facts[tag('Assets')] ?? data.facts[tag('LiabilitiesAndStockholdersEquity')] ?? [])
  return forms.flatMap(form => filings.find(filing => filing.form === form) ?? [])
}

const snapshots = []
for (const { ticker, cik } of flagships) {
  const body = await secText(factsUrl(cik))
  const data = normalizeSec(exactSecJson(body), cik, new Date().toISOString(), ticker)
  for (const filing of recentFilings(data)) {
    const observed = await fetchStatements(data, filing)
    if (!statementsComplete(observed)) {
      throw new Error(`${ticker} ${filing.form} ${filing.accn} is missing independent SEC statement evidence.`)
    }
    data.statements[filing.accn] = observed
    console.log(`${ticker} ${filing.form} ${filing.end} ${filing.accn}`)
  }
  snapshots.push(data)
}

const output = new URL('../src/data/snapshots.json', import.meta.url)
const temporary = new URL('../src/data/snapshots.json.tmp', import.meta.url)
const json = '[\n' + snapshots.map(snapshot => JSON.stringify(snapshot)).join(',\n') + '\n]\n'
await writeFile(temporary, json)
await rename(temporary, output)
console.log(`Captured ${snapshots.length} SEC snapshots (${Buffer.byteLength(json)} bytes).`)
