import { describe, expect, it, vi } from 'vitest'
import { getLiveLatest, publishLiveLatest, subscribeLiveLatest } from '@/lib/live-latest'

describe('live latest block store', () => {
  it('notifies subscribers when a newer block is published, and only then', () => {
    const fn = vi.fn()
    const off = subscribeLiveLatest(fn)
    publishLiveLatest([10, 1000, 5, 50])
    expect(getLiveLatest()).toEqual([10, 1000, 5, 50])
    publishLiveLatest([10, 1000, 5, 50])
    publishLiveLatest([9, 999, 1, 1])
    expect(fn).toHaveBeenCalledTimes(1)
    expect(getLiveLatest()?.[0]).toBe(10)
    off()
    publishLiveLatest([11, 1001, 1, 1])
    expect(fn).toHaveBeenCalledTimes(1)
    expect(getLiveLatest()?.[0]).toBe(11)
  })
})

describe('live last-transaction time', () => {
  it('keeps the newest block with transactions when an empty block follows it', async () => {
    const { getLiveLastTxAt, publishLiveLatest } = await import('@/lib/live-latest')
    publishLiveLatest([20, 2000, 3, 10])
    publishLiveLatest([21, 2001, 0, 0])
    expect(getLiveLastTxAt()).toBe(2000)
    publishLiveLatest([22, 2002, 1, 1])
    expect(getLiveLastTxAt()).toBe(2002)
  })
})

describe('live native price', () => {
  it('takes a quote fetched later than the one held and drops an earlier one', async () => {
    const { getLiveQuote, publishLiveQuote } = await import('@/lib/live-latest')
    publishLiveQuote({ price: 600, change24h: 1, at: 2000 })
    publishLiveQuote({ price: 590, change24h: 0.5, at: 1000 }) // another instance's older fetch
    expect(getLiveQuote()?.price).toBe(600)
    publishLiveQuote({ price: 605, change24h: 1.2, at: 3000 })
    expect(getLiveQuote()?.price).toBe(605)
  })

  it('lets a quote lapse when no newer one arrives in LIVE_QUOTE_MAX_MS, and tells subscribers', async () => {
    vi.useFakeTimers()
    try {
      const { getLiveQuote, publishLiveQuote, subscribeLiveLatest, LIVE_QUOTE_MAX_MS } = await import('@/lib/live-latest')
      const fn = vi.fn()
      const off = subscribeLiveLatest(fn)
      publishLiveQuote({ price: 610, change24h: 1, at: 10_000 })
      vi.advanceTimersByTime(LIVE_QUOTE_MAX_MS - 1000)
      expect(getLiveQuote()?.price).toBe(610)
      publishLiveQuote({ price: 610, change24h: 1, at: 10_000 }) // the same quote again does not renew it
      vi.advanceTimersByTime(1000)
      expect(getLiveQuote()).toBeNull()
      expect(fn).toHaveBeenCalledTimes(2) // the publish, then the lapse
      publishLiveQuote({ price: 611, change24h: 1, at: 20_000 }) // a newer one revives the card
      expect(getLiveQuote()?.price).toBe(611)
      off()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('live latest transactions', () => {
  it('takes rows for the same or a newer block, drops an older block\'s, and ignores an unchanged list', async () => {
    const { getLiveTxs, publishLiveTxs, subscribeLiveLatest } = await import('@/lib/live-latest')
    const row = (hash: string) => ({ hash, hashText: hash, t: 1, ago: '1s ago', from: { href: '/a', text: 'a' }, to: null, value: '0 BNB', status: true })
    const fn = vi.fn()
    const off = subscribeLiveLatest(fn)
    publishLiveTxs(100, [row('0x2'), row('0x1')])
    publishLiveTxs(99, [row('0x0')]) // an instance a block behind
    expect(getLiveTxs()?.map(r => r.hash)).toEqual(['0x2', '0x1'])
    publishLiveTxs(101, [row('0x2'), row('0x1')]) // nothing new
    publishLiveTxs(102, [row('0x3'), row('0x2')])
    expect(getLiveTxs()?.map(r => r.hash)).toEqual(['0x3', '0x2'])
    publishLiveTxs(102, [row('0x3'), row('0x2')]) // unchanged, but now held for block 102 ...
    publishLiveTxs(101, [row('0x2'), row('0x1')]) // ... so block 101's list is older
    expect(getLiveTxs()?.map(r => r.hash)).toEqual(['0x3', '0x2'])
    expect(fn).toHaveBeenCalledTimes(2)
    off()
  })
})

describe('live latest blocks', () => {
  it('takes the tape\'s newest blocks as they move forward, drops an older set, and ignores an unchanged one', async () => {
    const { getLiveBlocks, publishLiveBlocks, subscribeLiveLatest } = await import('@/lib/live-latest')
    const b = (n: number): [number, number, number, number] => [n, 1000 + n, 3, 40]
    const fn = vi.fn()
    const off = subscribeLiveLatest(fn)
    publishLiveBlocks([b(100), b(99)])
    publishLiveBlocks([b(99), b(98)]) // older than the one held
    publishLiveBlocks([b(100), b(99)]) // unchanged
    publishLiveBlocks([]) // nothing to show
    expect(getLiveBlocks()?.map(r => r[0])).toEqual([100, 99])
    publishLiveBlocks([b(101), b(100)])
    expect(getLiveBlocks()?.map(r => r[0])).toEqual([101, 100])
    expect(fn).toHaveBeenCalledTimes(2)
    off()
  })
})

describe('live 24h transaction count', () => {
  it('takes a count for the same or a newer block and drops one for an older block', async () => {
    const { getLiveTx24h, publishLiveTx24h, subscribeLiveLatest } = await import('@/lib/live-latest')
    const fn = vi.fn()
    const off = subscribeLiveLatest(fn)
    publishLiveTx24h(100, 5000)
    expect(getLiveTx24h()).toBe(5000)
    publishLiveTx24h(99, 4000) // an instance one block behind
    expect(getLiveTx24h()).toBe(5000)
    publishLiveTx24h(100, 5000)
    publishLiveTx24h(101, 4990) // a rolling window can go down
    expect(getLiveTx24h()).toBe(4990)
    expect(fn).toHaveBeenCalledTimes(2)
    off()
  })
})
