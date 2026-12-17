import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chainConfig } from '@/lib/chain'

const seed = chainConfig.nativeCirculatingSupply
const cgId = chainConfig.coingeckoId

type Reply = { ok: boolean; status?: number; body?: unknown } | Error
let reply: Reply
let calls: Array<{ url: string; revalidate: unknown }>

/** A fresh module per test: the supply estimate and retry clock are process state. */
async function load() {
  vi.resetModules()
  return import('@/lib/native-supply')
}

beforeEach(() => {
  calls = []
  reply = new Error('unreachable')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal)
  vi.stubGlobal('fetch', async (url: string, init?: { next?: { revalidate?: number } }) => {
    calls.push({ url, revalidate: init?.next?.revalidate })
    if (reply instanceof Error) throw reply
    const r = reply
    return { ok: r.ok, status: r.status ?? (r.ok ? 200 : 500), json: async () => r.body }
  })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('getCirculatingSupply', () => {
  it('is CoinGecko market cap ÷ its own price, so a cached answer stays consistent', async () => {
    const { getCirculatingSupply } = await load()
    reply = { ok: true, body: { [cgId]: { usd: 500, usd_market_cap: 500 * seed * 0.98 } } }
    expect(await getCirculatingSupply(0)).toBeCloseTo(seed * 0.98)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain(`ids=${cgId}`)
    expect(calls[0].url).toContain('include_market_cap=true')
    expect(calls[0].revalidate).toBe(3600)
  })

  it('falls back to the chain-config seed and waits 10 minutes before trying again', async () => {
    const { getCirculatingSupply } = await load()
    reply = { ok: false, status: 429 }
    expect(await getCirculatingSupply(0)).toBe(seed)
    expect(await getCirculatingSupply(9 * 60_000)).toBe(seed)
    expect(calls).toHaveLength(1)
    expect(String(vi.mocked(console.error).mock.calls[0])).toContain('429')

    reply = { ok: true, body: { [cgId]: { usd: 2, usd_market_cap: 2 * seed * 1.01 } } }
    expect(await getCirculatingSupply(10 * 60_000)).toBeCloseTo(seed * 1.01)
    expect(calls).toHaveLength(2)
  })

  it('keeps the last good estimate when a later attempt fails', async () => {
    const { getCirculatingSupply } = await load()
    reply = { ok: true, body: { [cgId]: { usd: 1, usd_market_cap: seed * 0.97 } } }
    await getCirculatingSupply(0)
    reply = new Error('fetch failed')
    expect(await getCirculatingSupply(60 * 60_000)).toBeCloseTo(seed * 0.97)
    expect(calls).toHaveLength(2)
  })

  it('ignores an answer outside half to twice the seed', async () => {
    const { getCirculatingSupply } = await load()
    reply = { ok: true, body: { [cgId]: { usd: 1, usd_market_cap: seed * 3 } } }
    expect(await getCirculatingSupply(0)).toBe(seed)
    reply = { ok: true, body: { [cgId]: { usd: 0, usd_market_cap: seed } } }
    expect(await getCirculatingSupply(60 * 60_000)).toBe(seed)
  })
})
