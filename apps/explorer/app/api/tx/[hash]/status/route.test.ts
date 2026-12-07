/**
 * GET /api/tx/<hash>/status: what a pending /tx page polls. In a block (indexed, or the node has the
 * receipt) drops the page's cached pending render; pending changes nothing; unknown is 404; a failed
 * node is 503, never a guess.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  row: false, dbFails: false, allowed: true,
  rpc: vi.fn(), revalidatePath: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: h.revalidatePath }))
vi.mock('@/lib/api-rate-limit', () => ({
  checkRateLimit: async () => h.allowed,
  clientIpBucket: () => '1.2.3.4',
  rateLimitResponse: (headers: Record<string, string>) => new Response('{}', { status: 429, headers }),
}))
vi.mock('@/lib/rpc-fallback', () => ({ fetchTxFactsFromRpc: h.rpc }))
vi.mock('@/lib/observability', () => ({ swallow: () => {} }))
vi.mock('@/lib/db', async () => {
  const { schema } = await import('@altscan/db')
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => {
      if (h.dbFails) throw new Error('db down')
      return h.row ? [{ hash: HASH }] : []
    },
  }
  return { schema, db: { select: () => chain } }
})

const HASH = '0x' + 'ab'.repeat(32)

async function get(hash = HASH) {
  const { GET } = await import('./route')
  const res = await GET(new Request(`http://x/api/tx/${hash}/status`), { params: Promise.resolve({ hash }) })
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}

beforeEach(() => {
  vi.resetModules() // a fresh route module: its once-a-minute memory starts empty
  Object.assign(h, { row: false, dbFails: false, allowed: true })
  h.rpc.mockReset()
  h.revalidatePath.mockReset()
})
afterEach(() => { vi.useRealTimers() })

describe('GET /api/tx/<hash>/status', () => {
  it('indexed: in a block, the cached page is dropped, and the node is not asked', async () => {
    h.row = true
    expect(await get()).toEqual({ status: 200, body: { pending: false } })
    expect(h.revalidatePath).toHaveBeenCalledWith(`/tx/${HASH}`)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('not indexed, but the node has its receipt: in a block, the cached page is dropped', async () => {
    h.rpc.mockResolvedValue({ pending: false })
    expect(await get()).toEqual({ status: 200, body: { pending: false } })
    expect(h.revalidatePath).toHaveBeenCalledWith(`/tx/${HASH}`)
  })

  it('still pending: nothing is dropped', async () => {
    h.rpc.mockResolvedValue({ pending: true })
    expect(await get()).toEqual({ status: 200, body: { pending: true } })
    expect(h.revalidatePath).not.toHaveBeenCalled()
  })

  it('a database error falls through to the node', async () => {
    h.dbFails = true
    h.rpc.mockResolvedValue({ pending: false })
    expect((await get()).body).toEqual({ pending: false })
  })

  it('unknown to the node (dropped or replaced) is 404; a failed node is 503; neither drops anything', async () => {
    h.rpc.mockResolvedValue(null)
    expect((await get()).status).toBe(404)
    h.rpc.mockRejectedValue(new Error('timeout'))
    expect((await get()).status).toBe(503)
    expect(h.revalidatePath).not.toHaveBeenCalled()
  })

  it('a landed page is dropped once a minute per hash, however often it is asked about', async () => {
    vi.useFakeTimers()
    h.row = true
    await get()
    await get()
    await get('0x' + 'ef'.repeat(32))
    expect(h.revalidatePath.mock.calls).toEqual([[`/tx/${HASH}`], [`/tx/0x${'ef'.repeat(32)}`]])
    vi.advanceTimersByTime(60_000)
    expect((await get()).body).toEqual({ pending: false })
    expect(h.revalidatePath).toHaveBeenCalledTimes(3)
  })

  it('a malformed hash is 400 and a limited client 429, before any lookup', async () => {
    expect((await get('0x12')).status).toBe(400)
    h.allowed = false
    expect((await get()).status).toBe(429)
    expect(h.rpc).not.toHaveBeenCalled()
  })
})
