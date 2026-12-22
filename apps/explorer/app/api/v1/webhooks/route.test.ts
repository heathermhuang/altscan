/**
 * POST /api/v1/webhooks: which event types a registration stores. The indexer only ever delivers 'tx'
 * (a webhook whose eventTypes lacks it is skipped), so a registration asking for nothing else used to
 * succeed, count against the owner's cap, and never fire. The database is faked; nothing here reaches it.
 */
import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openSigningKey } from '@altscan/db'

// selects: what each tx.select returns, in order (the owner's webhooks, then every active webhook's url).
const h = vi.hoisted(() => ({ inserted: [] as Array<{ eventTypes: string[] }>, selects: [] as unknown[][], locks: [] as string[] }))

vi.mock('@/lib/api-auth', () => ({
  authRequest: async () => ({ ok: true, limited: false }),
  authFailure: () => new Response(null, { status: 429 }),
  requireApiKeyOwner: async () => ({ ok: true }),
}))
vi.mock('@/lib/webhook-insert', async (orig) => ({
  ...(await orig<typeof import('@/lib/webhook-insert')>()),
  insertWebhookSql: (row: { eventTypes: string[] }) => { h.inserted.push(row); return 'insert' },
}))
vi.mock('@/lib/db', async () => {
  const { schema } = await import('@altscan/db')
  const tx = {
    execute: async (q: unknown) => {
      if (q === 'insert') return [{ id: 7 }]
      if (JSON.stringify(q).includes('nextval')) return [{ id: 7 }] // the id a sealed registration reserves
      h.locks.push(JSON.stringify(q))
      return []
    },
    select: () => ({ from: () => ({ where: async () => h.selects.shift() ?? [] }) }),
  }
  return { schema, db: { transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx) } }
})

const OWNER = '0x' + 'a'.repeat(40)
const post = async (eventTypes?: unknown, url = 'https://hooks.example.com/x') => {
  const { POST } = await import('@/app/api/v1/webhooks/route')
  return POST(new Request('http://x/api/v1/webhooks', {
    method: 'POST',
    body: JSON.stringify({ ownerAddress: OWNER, url, ...(eventTypes === undefined ? {} : { eventTypes }) }),
  }))
}

describe('POST /api/v1/webhooks eventTypes', () => {
  beforeEach(() => { h.inserted.length = 0; h.selects.length = 0; h.locks.length = 0 })

  it('defaults to tx and echoes it', async () => {
    const res = await post()
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ id: 7, eventTypes: ['tx'], ignoredEventTypes: [] })
    expect(h.inserted[0].eventTypes).toEqual(['tx'])
  })

  it.each([['token_transfer'], ['new_block'], ['token_transfer', 'new_block'], ['nonsense'], []])(
    'refuses a list without tx (%j): nothing would ever be delivered',
    async (...types) => {
      const res = await post(types)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toMatch(/only 'tx' events are delivered/)
      expect(h.inserted).toEqual([])
    },
  )

  // Older clients send ['tx', 'token_transfer']; rejecting that would break them for no gain.
  it('accepts a mixed list, stores only tx, and reports what it ignored', async () => {
    const res = await post(['tx', 'token_transfer', 'new_block'])
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ eventTypes: ['tx'], ignoredEventTypes: ['token_transfer', 'new_block'] })
    expect(h.inserted[0].eventTypes).toEqual(['tx'])
  })

  it('refuses an eventTypes that is not an array instead of throwing', async () => {
    const res = await post('tx')
    expect(res.status).toBe(400)
    expect(h.inserted).toEqual([])
  })
})

// The per-owner caps bound one wallet, and wallets are free: on 2026-10-22, 69 fresh wallets each registered one webhook,
// within an hour, on both chains, all aimed at one host. So active webhooks are capped in total and per URL host.
describe('POST /api/v1/webhooks caps across owners', () => {
  beforeEach(() => { h.inserted.length = 0; h.selects.length = 0; h.locks.length = 0 })
  const active = (n: number, url = (i: number) => `https://h${i}.example.org/hook`) => Array.from({ length: n }, (_, i) => ({ url: url(i) }))

  it('refuses a registration once 100 webhooks are active, whoever owns them', async () => {
    h.selects.push([], active(100))
    const res = await post(undefined)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/registrations are full/)
    expect(h.inserted).toEqual([])
  })

  it('refuses a sixth active webhook on the same host, by hostname and ignoring case', async () => {
    h.selects.push([], [...active(5, (i) => `https://Sink.Example.CN/r/${i}`), ...active(3)])
    const res = await post(undefined, 'https://sink.example.cn/another')
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/Maximum 5 active webhooks per URL host/)
    expect(h.inserted).toEqual([])
  })

  // 2026-12-20 audit, finding 22: `host.` is the same host written fully qualified, and had a count of its own.
  it.each([
    ['the new URL', 'https://sink.example.cn/r', 'https://sink.example.cn./another'],
    ['the active ones', 'https://sink.example.cn./r', 'https://sink.example.cn/another'],
  ])('counts a hostname with a trailing dot as the same host: %s', async (_name, existing, url) => {
    h.selects.push([], active(5, () => existing))
    const res = await post(undefined, url)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/Maximum 5 active webhooks per URL host/)
    expect(h.inserted).toEqual([])
  })

  it('accepts below both caps, and takes the global lock after the owner lock', async () => {
    h.selects.push([], [...active(4, () => 'https://sink.example.cn/r'), ...active(90)])
    expect((await post(undefined, 'https://sink.example.cn/x')).status).toBe(201)
    expect(h.locks).toHaveLength(2)
    expect(h.locks[1]).toContain('webhooks:global')
  })
})

// 2026-12-20 audit, finding 3: any port was accepted (6379 and 22 returned 201). Delivery refuses anything but 443,
// so registration says so up front instead of storing a webhook that can never be delivered.
describe('POST /api/v1/webhooks port', () => {
  beforeEach(() => { h.selects.length = 0 })

  it.each(['https://hooks.example.com:6379/x', 'https://hooks.example.com:22/x', 'https://hooks.example.com:8443/x'])(
    'refuses %s', async (url) => {
      h.selects.push([], [])
      const res = await post(undefined, url)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toMatch(/443/)
    })

  it('accepts 443 written out, which the URL parser treats as the default', async () => {
    h.selects.push([], [])
    expect((await post(undefined, 'https://hooks.example.com:443/x')).status).toBe(201)
  })
})

// 2026-12-20 audit, finding 8: registration stored the signing key in plaintext and the indexer sealed it up to a
// minute later (three after a restart), so a read of the table in that window could forge the webhook's signatures.
describe('POST /api/v1/webhooks sealing', () => {
  const KEY = 'ab'.repeat(32)
  const signingKeyOf = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex')
  beforeEach(() => { h.inserted.length = 0; h.selects.length = 0; h.locks.length = 0 })
  afterEach(() => { delete process.env.WEBHOOK_SECRET_KEY })

  it('with WEBHOOK_SECRET_KEY, writes only the sealed signing key, bound to the new id', async () => {
    process.env.WEBHOOK_SECRET_KEY = KEY
    h.selects.push([], [])
    const res = await post()
    expect(res.status).toBe(201)
    const { id, secret } = await res.json()
    const row = h.inserted[0] as unknown as { id?: number; secret?: string; secretEnc?: string }
    expect(row.secret).toBeUndefined()
    expect(row.id).toBe(id)
    expect(openSigningKey(row.secretEnc!, Buffer.from(KEY, 'hex'), id)).toBe(signingKeyOf(secret))
  })

  it('refuses with 503 and writes nothing when WEBHOOK_SECRET_KEY is malformed', async () => {
    process.env.WEBHOOK_SECRET_KEY = 'not-a-key'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.selects.push([], [])
    const res = await post()
    expect(res.status).toBe(503)
    expect(h.inserted).toEqual([])
  })

  it('without the key, writes the plaintext signing key as before, for the indexer to seal', async () => {
    h.selects.push([], [])
    const res = await post()
    const { secret } = await res.json()
    const row = h.inserted[0] as unknown as { secret?: string; secretEnc?: string }
    expect(row.secret).toBe(signingKeyOf(secret))
    expect(row.secretEnc).toBeUndefined()
  })
})

// 2026-12-20 audit, finding 28: a broken body answered 500, and the stored URL had no length limit.
describe('POST /api/v1/webhooks body', () => {
  beforeEach(() => { h.inserted.length = 0; h.selects.length = 0; h.locks.length = 0 })
  const raw = async (body: string) => {
    const { POST } = await import('@/app/api/v1/webhooks/route')
    return POST(new Request('http://x/api/v1/webhooks', { method: 'POST', body }))
  }
  const base = 'https://hooks.example.com/'
  const urlOf = (length: number) => base + 'x'.repeat(length - base.length)

  it.each(['{not json', '', 'null', '[]'])('answers 400 to %j', async (body) => {
    const res = await raw(body)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('Invalid JSON body')
  })

  it('refuses a URL over 2048 characters and accepts one of exactly 2048', async () => {
    const res = await post(undefined, urlOf(2049))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/at most 2048 characters/)
    expect(h.inserted).toEqual([])
    expect((await post(undefined, urlOf(2048))).status).toBe(201)
  })

  it.each([
    ['url', { url: [urlOf(40)] }],
    ['url with a NUL, which Postgres text refuses', { url: base + 'a\0b' }],
    ['ownerAddress', { ownerAddress: [OWNER] }],
    ['watchAddress', { watchAddress: [OWNER] }],
    ['falsy watchAddress', { watchAddress: 0 }],
  ])('answers 400 to a bad %s', async (_name, bad) => {
    expect((await raw(JSON.stringify({ ownerAddress: OWNER, url: urlOf(40), ...bad }))).status).toBe(400)
    expect(h.inserted).toEqual([])
  })
})
