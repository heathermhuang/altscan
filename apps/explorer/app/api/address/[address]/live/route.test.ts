/**
 * GET /api/address/<addr>/live: what an open address page polls. A bad address is 400 and never read; the
 * page's own rate-limit bucket; the answer is the shared per-address read, lowercased.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ allowed: true, buckets: [] as string[], read: vi.fn() }))

vi.mock('@/lib/api-rate-limit', () => ({
  checkRateLimit: async (key: string) => { h.buckets.push(key); return h.allowed },
  clientIpBucket: () => '1.2.3.4',
  rateLimitResponse: (headers: Record<string, string>) => new Response('{}', { status: 429, headers }),
}))
vi.mock('@/lib/address-live', () => ({ liveAddressNow: h.read }))

const ADDR = '0x' + 'Ab'.repeat(20)

async function get(address = ADDR) {
  const { GET } = await import('./route')
  const res = await GET(new Request(`http://x/api/address/${address}/live`), { params: Promise.resolve({ address }) })
  return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() as Record<string, unknown> }
}

beforeEach(() => {
  h.allowed = true
  h.buckets = []
  h.read.mockReset().mockResolvedValue({ at: 1, balance: null, txs: null })
})

describe('GET /api/address/<addr>/live', () => {
  it('answers the shared read for the lowercased address, from its own bucket', async () => {
    expect(await get()).toEqual({ status: 200, cache: 'public, max-age=4', body: { at: 1, balance: null, txs: null } })
    expect(h.read).toHaveBeenCalledWith(ADDR.toLowerCase())
    expect(h.buckets).toEqual(['addrlive:1.2.3.4'])
  })

  it('a malformed address is 400 and reads nothing', async () => {
    expect((await get('0x123')).status).toBe(400)
    expect(h.read).not.toHaveBeenCalled()
  })

  it('over the limit is 429 and reads nothing', async () => {
    h.allowed = false
    expect((await get()).status).toBe(429)
    expect(h.read).not.toHaveBeenCalled()
  })
})
