import { describe, expect, it, vi } from 'vitest'
import { createQuoteCache } from '@/lib/live-quote'

describe('createQuoteCache', () => {
  it('answers at once, then serves the fetched quote and refetches only after ttlMs', async () => {
    let now = 1000
    const fetchQuote = vi.fn(async () => ({ price: 600 + fetchQuote.mock.calls.length, change24h: 1.5 }))
    const c = createQuoteCache(fetchQuote, { ttlMs: 10_000, clock: () => now })
    expect(c.get()).toBeNull() // the first fetch is under way; nothing to serve yet
    await c.settled()
    expect(c.get()).toEqual({ price: 601, change24h: 1.5, at: 1000 })
    now += 5_000
    c.get()
    expect(fetchQuote).toHaveBeenCalledTimes(1)
    now += 5_000
    expect(c.get()?.price).toBe(601) // stale-while-refreshing
    await c.settled()
    expect(c.get()?.price).toBe(602)
    expect(fetchQuote).toHaveBeenCalledTimes(2)
  })

  it('keeps the last good quote through a failed fetch, and drops it once older than maxAgeMs', async () => {
    let now = 0
    let fail = false
    const onError = vi.fn()
    const c = createQuoteCache(async () => { if (fail) throw new Error('down'); return { price: 600, change24h: null } },
      { ttlMs: 10_000, maxAgeMs: 60_000, clock: () => now, onError })
    c.get(); await c.settled()
    fail = true
    now = 30_000
    c.get(); await c.settled()
    expect(c.get()?.price).toBe(600)
    expect(onError).toHaveBeenCalled()
    now = 61_000
    expect(c.get()).toBeNull()
  })

  it('ignores a source that answers with no price', async () => {
    let now = 0
    let q: { price: number; change24h: number | null } | null = { price: 600, change24h: 0 }
    const c = createQuoteCache(async () => q, { ttlMs: 1, clock: () => now })
    c.get(); await c.settled()
    q = null
    now = 5
    c.get(); await c.settled()
    expect(c.get()?.price).toBe(600)
  })

  it('runs one fetch at a time', async () => {
    let now = 0
    let release!: () => void
    const fetchQuote = vi.fn(() => new Promise<{ price: number; change24h: null }>(r => { release = () => r({ price: 1, change24h: null }) }))
    const c = createQuoteCache(fetchQuote, { ttlMs: 1, clock: () => now })
    c.get()
    now = 100
    c.get()
    expect(fetchQuote).toHaveBeenCalledTimes(1)
    release(); await c.settled()
  })
})
