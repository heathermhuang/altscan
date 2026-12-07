import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ db: {}, schema: {} }))

import { freshFor, liveBlocksFrom, liveTxsFrom, newestBlockOf } from './live-lists'
import { mergeLiveBlocks, type LiveBlocks } from '@/components/blocks/LiveBlockList'
import { mergeLiveTxs, type LiveTxs } from '@/components/transactions/LiveTxList'

const T = new Date('2026-12-07T00:00:00Z')
const tx = (hash: string, blockNumber: number) => ({
  hash: '0x' + hash.repeat(64), blockNumber, fromAddress: '0x' + '11'.repeat(20), toAddress: '0x' + '22'.repeat(20), value: '0', status: true, timestamp: T,
})
const STRIP = { txs: [{ i: 0, gas: 21_000, price: 5, ok: true }], gasLimit: 1_000_000 }

describe('liveBlocksFrom', () => {
  it('keys the list on its first (newest) block, with gas as strings and none as null', () => {
    const v = liveBlocksFrom([
      { number: 9, timestamp: T, miner: '0x' + '33'.repeat(20), txCount: 2, gasUsed: 21_000n, gasLimit: 30_000_000n },
      { number: 8, timestamp: T, miner: '0x' + '33'.repeat(20), txCount: 0, gasUsed: 0n, gasLimit: 30_000_000n },
    ], T.getTime())
    expect(v.n).toBe(9)
    expect(v.rows.map(r => [r.gasUsed, r.gasLimit])).toEqual([['21000', '30000000'], [null, '30000000']])
    expect(JSON.parse(JSON.stringify(v))).toEqual(v) // crosses as JSON unchanged
  })

  it('an empty page is n 0', () => {
    expect(liveBlocksFrom([])).toEqual({ n: 0, rows: [] })
  })
})

describe('liveTxsFrom', () => {
  it('keys on the highest block, not the first row: blocks can share a timestamp', () => {
    expect(newestBlockOf([tx('a', 776), tx('b', 777), tx('c', 776)])).toBe(777)
    const v = liveTxsFrom([tx('a', 776), tx('b', 777)], STRIP, T.getTime())
    expect(v).toMatchObject({ n: 777, strip: { n: 777, ...STRIP } })
    expect(v.rows.map(r => r.hash)).toEqual(['0x' + 'a'.repeat(64), '0x' + 'b'.repeat(64)])
  })

  it('no rows: n 0 and no strip', () => {
    expect(liveTxsFrom([], STRIP)).toEqual({ n: 0, rows: [], strip: null })
  })
})

describe('the live merges only move forward', () => {
  const blocks = (n: number): LiveBlocks => ({ n, rows: [{ number: n, t: 0, ago: '', txCount: 1 }] })
  const txs = (n: number, strip: LiveTxs['strip'] = null): LiveTxs => ({ n, rows: liveTxsFrom([tx('a', n)], null).rows, strip })

  it('blocks: a newer list replaces; an older, equal or empty one is dropped', () => {
    const held = blocks(10)
    expect(mergeLiveBlocks(held, blocks(11))).toEqual(blocks(11))
    expect(mergeLiveBlocks(held, blocks(9))).toBe(held)
    expect(mergeLiveBlocks(held, blocks(10))).toBe(held)
    expect(mergeLiveBlocks(held, { n: 12, rows: [] })).toBe(held)
  })

  it('txs: same rule, and a newer page whose block cannot be drawn keeps the strip it had', () => {
    const strip = { n: 10, ...STRIP }
    const held = txs(10, strip)
    expect(mergeLiveTxs(held, txs(9))).toBe(held)
    expect(mergeLiveTxs(held, txs(11)).strip).toBe(strip)
    const fresh = { n: 11, ...STRIP }
    expect(mergeLiveTxs(held, txs(11, fresh)).strip).toBe(fresh)
  })

  it('txs: the same block can repair a strip that is not its own, and nothing else', () => {
    const old = { n: 9, ...STRIP }
    const held = txs(10, old) // block 10's strip lookup failed: the band still shows block 9
    const repaired = mergeLiveTxs(held, txs(10, { n: 10, ...STRIP }))
    expect(repaired.strip?.n).toBe(10)
    expect(repaired.rows).toBe(held.rows)
    expect(mergeLiveTxs(held, txs(10))).toBe(held) // the lookup failed again
    expect(mergeLiveTxs(repaired, txs(10, { n: 10, ...STRIP }))).toBe(repaired) // already its own
    expect(mergeLiveTxs(txs(10), txs(10, { n: 10, ...STRIP })).strip?.n).toBe(10) // a page that started without one
  })
})

describe('freshFor', () => {
  afterEach(() => { vi.useRealTimers() })

  it('one query serves every call for `ms`; a failed one is not kept', async () => {
    vi.useFakeTimers()
    let calls = 0
    const q = vi.fn(async () => { calls++; if (calls === 2) throw new Error('db'); return calls })
    const latest = freshFor(2000, q)
    expect(await Promise.all([latest(), latest()])).toEqual([1, 1])
    vi.advanceTimersByTime(2000)
    await expect(latest()).rejects.toThrow('db')
    expect(await latest()).toBe(3) // the failure was dropped at once, not held for 2s
    expect(q).toHaveBeenCalledTimes(3)
  })

  it('a query slower than `ms` stays shared until it settles: no second read on a slow database', async () => {
    vi.useFakeTimers()
    let release!: (v: number) => void
    const q = vi.fn(() => new Promise<number>(r => { release = r }))
    const latest = freshFor(2000, q)
    const first = latest()
    vi.advanceTimersByTime(5000)
    expect(latest()).toBe(first)
    expect(q).toHaveBeenCalledTimes(1)
    release(7)
    expect(await first).toBe(7)
    expect(latest()).not.toBe(first) // answered and older than 2s: the next call queries again
    expect(q).toHaveBeenCalledTimes(2)
  })
})
