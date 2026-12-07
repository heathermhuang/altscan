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
