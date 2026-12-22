/**
 * GET /api/health: a failing completeness query still reports `unknown` to everyone (the public status
 * page alerts on it), but the raw driver message — which can name internal hosts — reaches only the admin view.
 * A blocks read that fails, times out or finds no row is `degraded`, never `ok`, and stays HTTP 200.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const DRIVER_ERROR = 'getaddrinfo ENOTFOUND dpg-internal-host-a'
type BlocksRead = 'row' | 'empty' | 'reject' | 'hang'
const h = vi.hoisted(() => ({ admin: false, blocks: 'row' as BlocksRead, reads: 0, gaps: 0, guardCalls: 0, badGapRow: false }))

vi.mock('@/lib/admin-auth', () => ({
  isAdminRequest: () => h.admin,
  refuseNonAdmin: async () => { h.guardCalls++; return h.admin ? null : new Response(null, { status: 401 }) },
}))
vi.mock('@/lib/providers', () => ({ getDataProviderHealth: async () => ({}) }))
vi.mock('@/lib/cache-registry', () => ({ getCacheSizes: () => ({}), getTotalCacheEntries: () => 0 }))
vi.mock('@altscan/explorer-core', () => ({ getRateLimitMapSize: () => 0 }))
vi.mock('@/lib/db', async () => {
  const { schema } = await import('@altscan/db')
  const chain = {
    from: () => chain,
    orderBy: () => chain,
    limit: async () => {
      h.reads++
      if (h.blocks === 'reject') throw new Error(DRIVER_ERROR)
      if (h.blocks === 'hang') return new Promise<never>(() => {})
      return h.blocks === 'row' ? [{ number: 100, timestamp: new Date(Date.now() - 3000) }] : []
    },
  }
  return {
    schema,
    db: {
      select: () => chain,
      execute: async () => { h.gaps++; if (h.badGapRow) return null; throw new Error(DRIVER_ERROR) },
    },
  }
})

/** The route keeps its last reads in the module, so each test loads it fresh. */
const reset = () => { vi.resetModules(); h.admin = false; h.blocks = 'row'; h.reads = 0; h.gaps = 0; h.guardCalls = 0; h.badGapRow = false }

const get = async (bearer = false) => {
  const { GET } = await import('@/app/api/health/route')
  const res = await GET(new Request('http://x/api/health', h.admin || bearer ? { headers: { authorization: 'Bearer x' } } : {}) as never)
  return res.json() as Promise<{
    status: string
    latestBlock: number | null
    lagSeconds: number | null
    completeness: Record<string, unknown>
  }>
}

describe('GET /api/health completeness failure', () => {
  beforeEach(reset)

  it('reports unknown publicly without the driver message', async () => {
    const body = await get()
    expect(body.completeness.status).toBe('unknown')
    expect(JSON.stringify(body)).not.toContain('ENOTFOUND')
  })

  it('reports unknown, not a 503, when the result cannot be read', async () => {
    h.badGapRow = true
    const body = await get()
    expect(body.status).toBe('ok')
    expect(body.completeness).toEqual({ status: 'unknown' })
  })

  it('keeps the reason for an admin caller', async () => {
    h.admin = true
    const body = await get()
    expect(body.completeness).toEqual({ status: 'unknown', reason: DRIVER_ERROR })
  })
})

describe('GET /api/health blocks read', () => {
  beforeEach(reset)
  afterEach(() => { vi.useRealTimers() })

  it('reports ok with the head when the read succeeds', async () => {
    const body = await get()
    expect(body.status).toBe('ok')
    expect(body.latestBlock).toBe(100)
    expect(body.lagSeconds).toBeGreaterThanOrEqual(0)
  })

  it('reports degraded, not ok, when the read throws', async () => {
    h.blocks = 'reject'
    const body = await get()
    expect(body.status).toBe('degraded')
    expect(body.latestBlock).toBeNull()
    expect(body.lagSeconds).toBeNull()
  })

  it('reports degraded when the read returns no row', async () => {
    h.blocks = 'empty'
    expect((await get()).status).toBe('degraded')
  })

  it('reports degraded when the read times out', async () => {
    h.blocks = 'hang'
    vi.useFakeTimers()
    const pending = get()
    await vi.advanceTimersByTimeAsync(8000)
    expect((await pending).status).toBe('degraded')
  })
})

// 2026-12-20 audit, finding 9: every anonymous hit ran two database queries, and any bearer was checked with no limit.
describe('GET /api/health under load', () => {
  beforeEach(() => { reset(); vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('shares one pair of reads between requests for 5 seconds, then reads again', async () => {
    for (let i = 0; i < 20; i++) await get()
    expect([h.reads, h.gaps]).toEqual([1, 1])
    await vi.advanceTimersByTimeAsync(5000)
    await get()
    expect([h.reads, h.gaps]).toEqual([2, 2])
  })

  it('shares a read still in flight, however slow, and a failed one', async () => {
    h.blocks = 'hang'
    const first = get()
    await vi.advanceTimersByTimeAsync(7000)
    const second = get()
    await vi.advanceTimersByTimeAsync(1000)
    expect((await first).status).toBe('degraded')
    expect((await second).status).toBe('degraded')
    expect((await get()).status).toBe('degraded')
    expect(h.reads).toBe(1)
  })

  it('still ages the lag between reads, so a stalled indexer is not hidden', async () => {
    const before = (await get()).lagSeconds!
    await vi.advanceTimersByTimeAsync(4000)
    expect((await get()).lagSeconds).toBe(before + 4)
    expect(h.reads).toBe(1)
  })

  it('does not hand an admin-only reason to an anonymous caller sharing the read', async () => {
    h.admin = true
    expect((await get()).completeness.reason).toBe(DRIVER_ERROR)
    h.admin = false
    expect(JSON.stringify(await get())).not.toContain('ENOTFOUND')
  })

  it('checks a bearer through the throttled guard, and answers publicly when it is refused', async () => {
    const body = await get(true)
    expect(h.guardCalls).toBe(1)
    expect(body.status).toBe('ok')
    expect(body).not.toHaveProperty('memory')
    await get()
    expect(h.guardCalls).toBe(1) // no bearer, no guard, no rate-limit round trip
  })
})
