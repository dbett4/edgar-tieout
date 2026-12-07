import { rename, writeFile } from 'node:fs/promises'
import { flagships } from '../src/data/flagships.ts'
import { exactSecJson, factsUrl, normalizeSec } from '../src/data/normalize.ts'
import { attachStatements, recentFilings, secText } from '../src/data/reports.ts'

const snapshots = []
for (const { ticker, cik } of flagships) {
  const body = await secText(factsUrl(cik))
  const data = normalizeSec(exactSecJson(body), cik, new Date().toISOString(), ticker)
  for (const filing of recentFilings(data)) {
    await attachStatements(data, filing)
    const observed = data.statements[filing.accn]
    if (!observed?.balanceCash || !observed.cashFlowEnding || !observed.incomeNet || !observed.cashFlowNet) {
      throw new Error(`${ticker} ${filing.form} ${filing.accn} is missing independent SEC statement evidence.`)
    }
    console.log(`${ticker} ${filing.form} ${filing.end} ${filing.accn}`)
  }
  snapshots.push(data)
}

const output = new URL('../src/data/snapshots.json', import.meta.url)
const temporary = new URL('../src/data/snapshots.json.tmp', import.meta.url)
const json = '[\n' + snapshots.map(snapshot => JSON.stringify(snapshot)).join(',\n') + '\n]\n'
await writeFile(temporary, json)
await rename(temporary, output)
console.log(`Captured ${snapshots.length} real SEC snapshots (${Buffer.byteLength(json)} bytes).`)
