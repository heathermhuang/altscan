import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Wallet } from 'ethers'

// POST /api/v1/keys is proven by a wallet signature, not a key, so it is admitted by IP alone: it used to run
// authRequest, which charged whatever X-API-Key the caller sent, someone else's included. And minting has an hourly
// bucket: on 2026-10-22, 69 fresh wallets minted 69 keys within one hour on each chain.
const h = vi.hoisted(() => ({ calls: [] as Array<{ key: string; max?: number; windowMs?: number }>, deny: new Set<string>(), authCalls: 0, minted: [] as Array<{ label: string | null }> }))

vi.mock('@/lib/api-rate-limit', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/api-rate-limit')>()),
  checkRateLimit: async (key: string, max?: number, windowMs?: number) => {
    h.calls.push({ key, max, windowMs })
    return ![...h.deny].some((d) => key.startsWith(d))
  },
  checkIpRateLimit: async () => { h.calls.push({ key: 'ip' }); return !h.deny.has('ip') },
  clientIpBucket: () => '203.0.113.9',
}))
vi.mock('@/lib/api-auth', () => ({
  authRequest: async () => { h.authCalls++; return { ok: true, limited: false } },
  authFailure: () => new Response(null, { status: 429 }),
  requireApiKeyOwner: async () => ({ ok: true }),
}))
vi.mock('@/lib/db', () => ({ db: {}, schema: {} }))
vi.mock('@/lib/api-key-mint', () => ({
  mintApiKey: async (_db: unknown, _owner: string, key: { label: string | null }) => { h.minted.push(key); return { ok: true, id: 1 } },
}))

const mint = async () => {
  const { POST } = await import('./route')
  return POST(new Request('http://x/api/v1/keys', {
    method: 'POST',
    headers: { 'x-api-key': 'bnbs_someone_elses_key' },
    body: JSON.stringify({ ownerAddress: '0x' + 'a'.repeat(40) }),   // no signature: refused after admission
  }))
}

beforeEach(() => { h.calls = []; h.deny = new Set(); h.authCalls = 0; h.minted = [] })

describe('POST /api/v1/keys admission', () => {
  it('never runs authRequest, so the X-API-Key it carries is not charged', async () => {
    expect((await mint()).status).toBe(400)
    expect(h.authCalls).toBe(0)
    expect(h.calls.map((c) => c.key)).toEqual(['ip', 'mint:203.0.113.9'])
  })

  it('charges an hourly mint bucket of 5 per client', async () => {
    await mint()
    expect(h.calls[1]).toEqual({ key: 'mint:203.0.113.9', max: 5, windowMs: 60 * 60 * 1000 })
  })

  it.each(['ip', 'mint:'])('refuses with 429 when the %s bucket is spent, before checking the signature', async (bucket) => {
    h.deny.add(bucket)
    expect((await mint()).status).toBe(429)
  })
})

// 2026-12-20 audit, finding 28: these reached request.json() or the varchar(255) insert unchecked and answered 500.
describe('POST /api/v1/keys body', () => {
  const wallet = Wallet.createRandom()
  const post = async (body: string) => {
    const { POST } = await import('./route')
    return POST(new Request('http://x/api/v1/keys', { method: 'POST', body }))
  }
  const signed = async (extra: object) => {
    const timestamp = Date.now()
    const signature = await wallet.signMessage(`BNBScan API Key Request\nAddress: ${wallet.address.toLowerCase()}\nTimestamp: ${timestamp}`)
    return post(JSON.stringify({ ownerAddress: wallet.address, signature, timestamp, ...extra }))
  }

  it.each(['{not json', '', 'null', '[]', '"text"'])('answers 400 to %j', async (body) => {
    const res = await post(body)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('Invalid JSON body')
  })

  it('answers 400 to an ownerAddress that is not a string', async () => {
    expect((await signed({ ownerAddress: [wallet.address] })).status).toBe(400)
  })

  it.each([['256 characters', 'x'.repeat(256)], ['a number', 5], ['an object', {}], ['a NUL, which Postgres text refuses', 'a\0b']])(
    'refuses a label that is %s', async (_name, label) => {
      const res = await signed({ label })
      expect(res.status).toBe(400)
      expect((await res.json()).error).toMatch(/^label must be/)
      expect(h.minted).toEqual([])
    })

  it.each([[undefined, null], [null, null], ['', ''], ['x'.repeat(255), 'x'.repeat(255)]])(
    'still mints with label %j', async (label, stored) => {
      expect((await signed({ label })).status).toBe(201)
      expect(h.minted[0].label).toBe(stored)
    })
})
