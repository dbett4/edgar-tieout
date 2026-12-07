import { hex } from './money.ts'

const encoder = new TextEncoder()
const capacity = 1000
const tokenPattern = /^v1\.([a-f0-9]{32})\.([a-f0-9]{64})$/

interface CommitRecord<T> {
  digest: string
  decision: T
}

export class ConfirmationLedger<T> {
  private readonly key: Promise<CryptoKey>
  private readonly commits = new Map<string, CommitRecord<T>>()

  constructor(secret?: string) {
    const material = secret ? encoder.encode(secret) : crypto.getRandomValues(new Uint8Array(32))
    this.key = crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
  }

  async issue(digest: string, idempotencyKey: string): Promise<string> {
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)))
    const mac = await crypto.subtle.sign('HMAC', await this.key, encoder.encode(`${nonce}.${digest}.${idempotencyKey}`))
    return `v1.${nonce}.${hex(mac)}`
  }

  async verify(token: string, digest: string, idempotencyKey: string): Promise<boolean> {
    const match = tokenPattern.exec(token)
    if (!match) return false
    const mac = Uint8Array.from(match[2].match(/../g) ?? [], byte => parseInt(byte, 16))
    return crypto.subtle.verify('HMAC', await this.key, mac, encoder.encode(`${match[1]}.${digest}.${idempotencyKey}`))
  }

  digestFor(idempotencyKey: string): string | undefined {
    return this.commits.get(idempotencyKey)?.digest
  }

  commit(idempotencyKey: string, digest: string, decision: T): CommitRecord<T> {
    const existing = this.commits.get(idempotencyKey)
    if (existing) return existing
    const oldest = this.commits.keys().next()
    if (this.commits.size >= capacity && !oldest.done) this.commits.delete(oldest.value)
    const record = { digest, decision }
    this.commits.set(idempotencyKey, record)
    return record
  }
}
