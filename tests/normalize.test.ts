import test from 'node:test'
import assert from 'node:assert/strict'
import { exactSecJson, normalizeSec } from '../src/data/normalize.ts'
import { balancedFacts, companyFactsJson } from './sec-stub.ts'

const cik = '0000000042'
const accn = '0000000042-26-000001'
const parse = (facts: Parameters<typeof companyFactsJson>[2], responseCik = cik) =>
  normalizeSec(exactSecJson(companyFactsJson(responseCik, 'Fixture Corp', facts)), cik, '2026-12-07T00:00:00.000Z')

test('malformed SEC facts are dropped and valid ones keep exact decimals', () => {
  const base = { end: '2025-12-31', accn, form: '10-K', filed: '2026-02-15' }
  const data = parse({
    ...balancedFacts(accn, '2025-12-31', '2025-01-01', '2026-02-15'),
    AccountsReceivableNetCurrent: [
      { ...base, val: '123.45' },
      { ...base, val: '1.001', accn: '0000000042-26-000002' },
      { ...base, val: 5, end: '2025-13-40' },
      { ...base, val: 5, filed: '2025-12-30' },
      { ...base, val: 5, form: '8-K' },
      { ...base, val: 5, accn: 'bad' },
      { ...base, val: 5, start: '2026-01-01' },
      { ...base, val: 'NaN' },
    ],
    InventoryNet: [{ ...base, val: '90071992547409931234.56', fp: 'Q9', fy: 2025.5 }],
    UnsupportedConcept: [{ ...base, val: 1 }],
  })
  assert.deepEqual(data.facts['us-gaap:AccountsReceivableNetCurrent']?.map(point => point.val), ['123.45'])
  const [inventory] = data.facts['us-gaap:InventoryNet'] ?? []
  assert.equal(inventory.val, '90071992547409931234.56')
  assert.equal(inventory.fp, undefined)
  assert.equal(inventory.fy, undefined)
  assert.equal(Object.keys(data.facts).some(concept => concept.includes('Unsupported')), false)
})

test('a company facts response for another CIK or without balance sheet facts is rejected', () => {
  assert.throws(() => parse(balancedFacts(accn, '2025-12-31', '2025-01-01', '2026-02-15'), '0000000043'), /did not match the requested CIK/)
  assert.throws(() => parse({}), (error: unknown) => error instanceof RangeError && /No USD/.test(error.message))
})
