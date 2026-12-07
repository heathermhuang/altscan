import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ db: {}, schema: {} }))

import { liveWhalesFrom } from './whales-live'
import { parseWhalePeriod } from './whales'
import { mergeLiveWhales } from '@/components/whales/LiveWhalesTable'
import { chainConfig } from './chain'

const T = new Date('2026-12-07T00:00:00Z')
const row = (hash: string, over: Record<string, unknown> = {}) => ({
  hash, fromAddress: '0x' + '1'.repeat(40), toAddress: '0x' + '2'.repeat(40), value: '1234560000000000000000', blockNumber: 1,
  timestamp: T, transferType: 'native' as const, decimals: 18, usd: 1_500_000, ...over,
})

describe('liveWhalesFrom', () => {
  it('formats each ranked row as the table draws it, and crosses as JSON unchanged', () => {
    const v = liveWhalesFrom({ rows: [row('0xa'), row('0xb', { toAddress: null, usd: null, transferType: 'token', tokenSymbol: 'USDT' })], nativeUsd: 600, degraded: false, at: 5 }, T.getTime() + 60_000)
    expect(v.at).toBe(5)
    expect(v.rows.map(r => [r.key, r.amount, r.symbol, r.usd, r.ago, r.to?.href ?? null])).toEqual([
      ['0xa-native-0', '1,234.56', chainConfig.currency, '≈ $1.5M', '1m ago', '/address/0x' + '2'.repeat(40)],
      ['0xb-token-1', '1,234.56', 'USDT', 'no price', '1m ago', null],
    ])
    expect(JSON.parse(JSON.stringify(v))).toEqual(v)
  })

  it('a failed half rides along, so an empty table says so', () => {
    expect(liveWhalesFrom({ rows: [], nativeUsd: null, degraded: true, at: 1 })).toEqual({ at: 1, degraded: true, rows: [] })
  })
})

describe('mergeLiveWhales', () => {
  it('a later ranking replaces; one taken no later (another instance, older) is dropped', () => {
    const at = (n: number) => ({ at: n, degraded: false, rows: [] })
    const held = at(10)
    expect(mergeLiveWhales(held, at(11))).toEqual(at(11))
    expect(mergeLiveWhales(held, at(10))).toBe(held)
    expect(mergeLiveWhales(held, at(9))).toBe(held)
  })
})

describe('parseWhalePeriod', () => {
  it('keeps a known period, the retired 7d included; anything else is 24h', () => {
    expect(['1h', '24h', '7d', 'all'].map(parseWhalePeriod)).toEqual(['1h', '24h', '7d', 'all'])
    expect([undefined, null, '', '30d', '1H'].map(parseWhalePeriod)).toEqual(['24h', '24h', '24h', '24h', '24h'])
  })
})
