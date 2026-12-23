/**
 * notifyWebhooks is fired once per block without being awaited (block-processor), and a run
 * waits on each delivery in turn. Endpoints that answer slowly therefore stack one run per
 * block; past the cap, a block's notifications are skipped instead of growing without bound.
 * The database and network are faked; nothing here reaches either.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ selects: 0, fetches: 0, release: [] as Array<() => void>, rows: null as unknown[] | null }))

vi.mock('./db', async (orig) => {
  const where = async () => {
    h.selects++
    return h.rows ?? [{ id: 1, url: 'https://hooks.example.com/x', secret: 'k', watchAddress: null, eventTypes: ['tx'] }]
  }
  const db = {
    select: () => ({ from: () => ({ where }) }),
    execute: async () => [{ webhook_id: 1, secret: 'k', secret_enc: null }], // the delivery claim, with the current key
    update: () => ({ set: () => ({ where: async () => [] }) }),
  }
  return { ...(await orig<typeof import('./db')>()), getDb: () => db }
})
vi.mock('node:dns/promises', () => ({ default: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] } }))
// Delivery POSTs through webhook-http's pinned socket; route it back through the fetch these tests stub.
vi.mock('./webhook-http', async (orig) => ({ ...(await orig<typeof import('./webhook-http')>()), postPinned: (url: string, init: RequestInit) => fetch(url, init) }))

const tx = [{ hash: '0x01', fromAddress: '0x' + 'a'.repeat(40), toAddress: null, value: '1' }]

afterEach(() => { vi.unstubAllGlobals() })

describe('notifyWebhooks in-flight cap', () => {
  it('skips a block while the cap of runs is still waiting on deliveries', async () => {
    vi.stubGlobal('fetch', () => {
      h.fetches++
      return new Promise<Response>((resolve) => h.release.push(() => resolve(new Response(null, { status: 200 }))))
    })
    const { notifyWebhooks, MAX_INFLIGHT_NOTIFY_RUNS } = await import('./webhook-notifier')

    const runs = Array.from({ length: MAX_INFLIGHT_NOTIFY_RUNS }, (_, i) =>
      notifyWebhooks(tx, i, new Date(), `0x${i}`))
    await vi.waitFor(() => expect(h.fetches).toBe(MAX_INFLIGHT_NOTIFY_RUNS))

    await notifyWebhooks(tx, 999, new Date(), '0x999') // returns at once: no select, no delivery
    expect(h.selects).toBe(MAX_INFLIGHT_NOTIFY_RUNS)

    h.release.forEach((r) => r())
    await Promise.all(runs)
    // Slots free again once the slow runs finish.
    h.release.length = 0
    const next = notifyWebhooks(tx, 1000, new Date(), '0x1000')
    await vi.waitFor(() => expect(h.fetches).toBe(MAX_INFLIGHT_NOTIFY_RUNS + 1))
    h.release.forEach((r) => r())
    await next
    expect(h.selects).toBe(MAX_INFLIGHT_NOTIFY_RUNS + 1)
  })
})

// f027. Both chains deliver the same shape from the same code, so a consumer registered on BNB and ETH had no
// way to tell a payload's chain apart. The field is additive: nothing existing moves or changes type.
describe('notifyWebhooks payload', () => {
  const deliveredBody = async (): Promise<Record<string, unknown>> => {
    let sent: RequestInit | undefined
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent = init
      return new Response(null, { status: 200 })
    })
    const { notifyWebhooks } = await import('./webhook-notifier')
    await notifyWebhooks(tx, 42, new Date(0), '0x42')
    if (!sent) throw new Error('no delivery was attempted')
    return JSON.parse(sent.body as string)
  }

  afterEach(() => { delete process.env.CHAIN })

  it('carries the chain id, 56 on bnb and 1 on eth', async () => {
    process.env.CHAIN = 'bnb'
    expect((await deliveredBody()).chainId).toBe(56)
    process.env.CHAIN = 'eth'
    expect((await deliveredBody()).chainId).toBe(1)
  })

  // A webhook goes out before its block is final. The number alone cannot tell the block from the one that replaces it.
  it('carries the hash of the block the transactions are in', async () => {
    expect((await deliveredBody()).blockHash).toBe('0x42')
  })

  it('keeps every existing field', async () => {
    const body = await deliveredBody()
    expect(Object.keys(body).sort()).toEqual(['blockHash', 'blockNumber', 'chainId', 'count', 'data', 'event', 'timestamp'])
    expect(body).toMatchObject({ event: 'tx', blockNumber: 42, count: 1 })
  })
})

// A run POSTs one webhook at a time, up to 10 s each, so a block matching many held its run (and the runs behind it)
// for minutes. Past the cap a block delivers that many, from a start that moves with the block number.
describe('pickDeliveries', () => {
  const due = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 100 + i }))

  it('keeps everything up to the cap', async () => {
    const { pickDeliveries } = await import('./webhook-notifier')
    expect(pickDeliveries(due(3), 7, 16).map((d) => d.id)).toEqual([100, 101, 102])
  })

  it('past the cap, takes the cap from the cursor, wrapping around', async () => {
    const { pickDeliveries } = await import('./webhook-notifier')
    expect(pickDeliveries(due(5), 4, 3).map((d) => d.id)).toEqual([104, 100, 101])
    expect(pickDeliveries(due(5), 7, 3).map((d) => d.id)).toEqual([102, 103, 104])   // 7 % 5 = 2
  })

  it('gives every due webhook a turn within ceil(due / cap) capped runs as the cursor advances by the cap', async () => {
    const { pickDeliveries } = await import('./webhook-notifier')
    const seen = new Set<number>()
    for (let run = 0; run < 3; run++) for (const d of pickDeliveries(due(40), run * 16, 16)) seen.add(d.id)
    expect(seen.size).toBe(40)
  })
})

describe('notifyWebhooks per-block delivery cap', () => {
  afterEach(() => { h.rows = null })

  // Codex round one: a start derived from block height starves a subset when the webhooks are only due at some heights.
  // With 32 due only on even blocks, (block x 16) % 32 was always 0, so ids 17-32 never fired.
  it('reaches every webhook when they are due only on even blocks', async () => {
    h.rows = Array.from({ length: 32 }, (_, i) => ({ id: i + 1, url: `https://e${i}.example.com/x`, secret: 'k', watchAddress: null, eventTypes: ['tx'] }))
    const urls = new Set<string>()
    vi.stubGlobal('fetch', async (url: string) => { urls.add(String(url)); return new Response(null, { status: 200 }) })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { notifyWebhooks } = await import('./webhook-notifier')
    for (const b of [3000, 3002]) await notifyWebhooks(tx, b, new Date(), `0x${b}`)
    expect(urls.size).toBe(32)
    warn.mockRestore()
  })

  it('POSTs at most WEBHOOK_DELIVERIES_PER_BLOCK webhooks for one block, and says so', async () => {
    h.rows = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, url: `https://h${i}.example.com/x`, secret: 'k', watchAddress: null, eventTypes: ['tx'] }))
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => { urls.push(String(url)); return new Response(null, { status: 200 }) })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { notifyWebhooks, WEBHOOK_DELIVERIES_PER_BLOCK } = await import('./webhook-notifier')
    await notifyWebhooks(tx, 2000, new Date(), '0x2000')
    expect(urls).toHaveLength(WEBHOOK_DELIVERIES_PER_BLOCK)
    expect(new Set(urls).size).toBe(WEBHOOK_DELIVERIES_PER_BLOCK)
    expect(warn.mock.calls.some((c) => String(c[0]).includes('40 webhooks due, delivered 16'))).toBe(true)
    warn.mockRestore()
  })
})
