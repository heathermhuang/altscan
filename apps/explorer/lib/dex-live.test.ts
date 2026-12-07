import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ db: {}, schema: {} }))

import { liveDexFrom } from './dex-live'
import { mergeLiveDex } from '@/components/dex/LiveDexTrades'

const A = '0x' + 'a'.repeat(40)
const B = '0x' + 'b'.repeat(40)
const T = new Date('2026-12-07T00:00:00Z')
const trade = (id: number, blockNumber: number) => ({
  id, txHash: '0x' + String(id).repeat(64).slice(0, 64), dex: 'PancakeSwap', pairAddress: '0x' + 'd'.repeat(40),
  tokenIn: A, tokenOut: B, amountIn: '1500000000000000000', amountOut: '2000000000000000000',
  maker: '0x' + '1'.repeat(40), blockNumber, timestamp: T,
})
const tokens = [{ address: A, decimals: 18, symbol: 'CAKE', name: 'x' }, { address: B, decimals: 18, symbol: 'WBNB', name: 'y' }]

describe('liveDexFrom', () => {
  it('keys on the highest block, not the first row, and crosses as JSON unchanged', () => {
    const v = liveDexFrom([trade(1, 776), trade(2, 777)], tokens, null, T.getTime() + 5000)
    expect(v.n).toBe(777)
    expect(v.rows.map(r => [r.id, r.in.symbol, r.out.symbol, r.ago])).toEqual([[1, 'CAKE', 'WBNB', '5s ago'], [2, 'CAKE', 'WBNB', '5s ago']])
    expect(v.strip?.tiles).toHaveLength(2)
    expect(JSON.parse(JSON.stringify(v))).toEqual(v)
  })

  it('a cached trade (ISO timestamp) and a fresh one (Date) format the same', () => {
    const fresh = liveDexFrom([trade(1, 9)], tokens, null, T.getTime())
    const cached = liveDexFrom([{ ...trade(1, 9), timestamp: T.toISOString() }], tokens, null, T.getTime())
    expect(cached).toEqual(fresh)
  })

  it('no trades: n 0, no rows, no strip', () => {
    expect(liveDexFrom([], [], null)).toEqual({ n: 0, rows: [], strip: null })
  })
})

describe('mergeLiveDex only moves forward', () => {
  it('a later block replaces; the same, an older or an empty answer is dropped', () => {
    const at = (n: number) => liveDexFrom([trade(n, n)], tokens, null, T.getTime())
    const held = at(10)
    expect(mergeLiveDex(held, at(11))).toEqual(at(11))
    expect(mergeLiveDex(held, at(10))).toBe(held)
    expect(mergeLiveDex(held, at(9))).toBe(held)
    expect(mergeLiveDex(held, { n: 12, rows: [], strip: null })).toBe(held)
  })
})
