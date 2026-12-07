export const absolute = (value: bigint) => value < 0n ? -value : value

export type Wire<T> = T extends bigint ? string : T extends object ? { [K in keyof T]: Wire<T[K]> } : T

export function toCents(dollars: string): bigint {
  const decimal = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(dollars)
  if (!decimal) throw new Error('Invalid USD decimal.')
  const [, sign, whole, fraction = '', exponent = '0'] = decimal
  const shift = 2 + Number(exponent) - fraction.length
  if (!Number.isInteger(shift) || Math.abs(shift) > 64) throw new Error('USD exponent out of range.')
  const digits = BigInt(whole + fraction)
  const factor = 10n ** BigInt(Math.abs(shift))
  if (shift < 0 && digits % factor !== 0n) throw new Error('USD fact has fractional cents.')
  const scaled = shift < 0 ? digits / factor : digits * factor
  return sign ? -scaled : scaled
}

export function formatUsd(cents: bigint): string {
  const magnitude = absolute(cents)
  return `${cents < 0n ? '-' : ''}$${(magnitude / 100n).toLocaleString('en-US')}.${(magnitude % 100n).toString().padStart(2, '0')}`
}

export function wireJson(value: unknown, space?: number): string {
  return JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item, space)
}

export function toWire<T>(value: T): Wire<T>
export function toWire(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map(toWire)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toWire(item)]))
  return value
}

export async function hash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(wireJson(value)))
  return hex(digest)
}

export function hex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}
