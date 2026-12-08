import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  balance: 0n as bigint | Error,
  rows: [] as Record<string, unknown>[] | Error,
  calls: { balance: 0, rows: 0 },
  gate: null as Promise<void> | null,
}))

vi.mock('@/lib/db', () => ({ db: {}, schema: { transactions: { txIndex: 'tx_index' } } }))
vi.mock('@/lib/address-query', () => ({
  selectByAddress: async () => {
    h.calls.rows++
    if (h.gate) await h.gate
    if (h.rows instanceof Error) throw h.rows
    return h.rows
  },
}))
vi.mock('@/lib/rpc', () => ({
  getWebProvider: async () => ({
    getBalance: async () => {
      h.calls.balance++
      if (h.balance instanceof Error) throw h.balance
      return h.balance
    },
  }),
}))
vi.mock('@/lib/native-price', () => ({ fetchNativeUsd: async () => 600 }))
vi.mock('@/lib/observability', () => ({ swallow: () => {} }))

import { addressBalanceView, addressTxView, liveAddressNow } from './address-live'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EMPTY_HEAD, extendLive, IndexedSummary, LIVE_TXS_ROWS, mergeLiveAddress, type LiveAddress, type LiveHead } from '@/app/address/[address]/LiveAddress'
import { PER_PAGE } from './list-pages'

const ME = '0x' + '7'.repeat(40)
const OTHER = '0x' + '2'.repeat(40)
const tx = (over: Record<string, unknown> = {}) => ({
  hash: '0x' + 'a'.repeat(64), timestamp: new Date('2026-12-07T00:00:00Z'), value: '1500000000000000000.000000000000000000',
  fromAddress: OTHER, toAddress: ME, blockNumber: 9, txIndex: 3, ...over,
})

beforeEach(() => {
  h.balance = 0n
  h.rows = []
  h.calls = { balance: 0, rows: 0 }
  h.gate = null
})

describe('addressBalanceView', () => {
  it('prints the balance as the page does: two decimals for the sentence, eight for the fact, USD both ways', () => {
    expect(addressBalanceView(1234_567890123n * 10n ** 9n, 600)).toEqual({
      holds: '1,234.57', full: '1,234.56789012', usd: '$740,740.73', usdCompact: '$740.74K',
    })
  })

  it('a zero balance has no USD line, and no price means no USD at all', () => {
    expect(addressBalanceView(0n, 600)).toMatchObject({ full: '0', usd: null, usdCompact: null })
    expect(addressBalanceView(10n ** 18n, null)).toMatchObject({ full: '1', usd: null, usdCompact: null })
  })

  it('under ten cents keeps its exact USD figure but leaves it out of the sentence', () => {
    expect(addressBalanceView(10n ** 14n, 600)).toMatchObject({ usd: '$0.06', usdCompact: null })
  })
})

describe('addressTxView', () => {
  it('an incoming tx names its sender, an outgoing one its recipient, a contract creation nobody', () => {
    expect(addressTxView(ME, tx())).toMatchObject({ out: false, other: { href: `/address/${OTHER}` }, block: 9, index: 3 })
    expect(addressTxView(ME, tx({ fromAddress: ME, toAddress: OTHER }))).toMatchObject({ out: true, other: { href: `/address/${OTHER}` } })
    expect(addressTxView(ME, tx({ fromAddress: ME, toAddress: null }))).toMatchObject({ out: true, other: null, to: null })
  })

  // A failed tx moved no value, but the row read like a successful send and the ledger drew its value as moved.
  it('marks a failed tx, and only a failed one (an unknown status is not a failure)', () => {
    expect(addressTxView(ME, tx({ status: false })).failed).toBe(true)
    expect(addressTxView(ME, tx({ status: true })).failed).toBe(false)
    expect(addressTxView(ME, tx({ status: null })).failed).toBe(false)
    expect(addressTxView(ME, tx()).failed).toBe(false)
  })

  it('crosses as JSON unchanged', () => {
    const v = addressTxView(ME, tx())
    expect(JSON.parse(JSON.stringify(v))).toEqual(v)
    expect(v.t).toBe(Date.parse('2026-12-07T00:00:00Z'))
  })
})

describe('mergeLiveAddress', () => {
  const live = (at: number, over: Partial<LiveAddress> = {}): LiveAddress => ({ at, balance: null, txs: [], ...over })
  const bal = addressBalanceView(10n ** 18n, null)

  it('a later read replaces part by part, keeping a part it could not read', () => {
    const held = live(10, { balance: bal })
    expect(mergeLiveAddress(held, live(11, { txs: [addressTxView(ME, tx())] }))).toEqual({ at: 11, balance: bal, txs: [addressTxView(ME, tx())] })
    expect(mergeLiveAddress(live(10, { txs: [addressTxView(ME, tx())] }), live(11, { balance: bal, txs: null })).txs).toHaveLength(1)
  })

  it('a read that started no later (another web instance, older) is dropped', () => {
    const held = live(10)
    expect(mergeLiveAddress(held, live(10, { balance: bal }))).toBe(held)
    expect(mergeLiveAddress(held, live(9, { balance: bal }))).toBe(held)
  })
})

describe('liveAddressNow', () => {
  it('reads the balance and the newest page, formatted', async () => {
    h.balance = 2n * 10n ** 18n
    h.rows = [tx()]
    const v = await liveAddressNow('0x' + '1'.repeat(40))
    expect(v.balance).toMatchObject({ full: '2', usd: '$1,200.00' })
    expect(v.txs).toEqual([addressTxView('0x' + '1'.repeat(40), tx())])
  })

  it('a failed part is null and the other still answers', async () => {
    h.balance = new Error('rpc down')
    h.rows = [tx()]
    expect(await liveAddressNow('0x' + '3'.repeat(40))).toMatchObject({ balance: null, txs: [expect.any(Object)] })
    h.balance = 1n
    h.rows = new Error('db down')
    expect(await liveAddressNow('0x' + '4'.repeat(40))).toMatchObject({ balance: expect.any(Object), txs: null })
  })

  it('one read per address while it is in flight and just after, however many polls ask', async () => {
    let open!: () => void
    h.gate = new Promise<void>(r => { open = r })
    const a = '0x' + '5'.repeat(40)
    const first = liveAddressNow(a)
    const second = liveAddressNow(a)
    expect(second).toBe(first)
    open()
    await first
    expect(liveAddressNow(a)).toBe(first)
    expect(h.calls).toEqual({ balance: 1, rows: 1 })
    // Another address is its own read.
    await liveAddressNow('0x' + '6'.repeat(40))
    expect(h.calls).toEqual({ balance: 2, rows: 2 })
  })
})

describe('extendLive', () => {
  const v = (hash: string, block: number) => addressTxView(ME, tx({ hash, blockNumber: block }))
  const page = [{ hash: '0xB', blockNumber: '20' }, { hash: '0xc', blockNumber: '19' }]
  const ids = (h: LiveHead) => [h.detached, h.rows.map(t => t.hash)]

  it('adds the polled rows in a later block than the page, newest first, never one the page has', () => {
    expect(ids(extendLive(page, EMPTY_HEAD, [v('0xe', 22), v('0xd', 21), v('0xb', 20), v('0xa', 18)]))).toEqual([false, ['0xe', '0xd']])
    expect(extendLive([{ hash: '0xD', blockNumber: '20' }], EMPTY_HEAD, [v('0xd', 21)])).toBe(EMPTY_HEAD)
  })

  it('keeps rows a later poll has rolled past', () => {
    const full = (from: number) => Array.from({ length: LIVE_TXS_ROWS }, (_, i) => v('0x' + (from - i), from - i))
    const first = extendLive(page, EMPTY_HEAD, full(40))   // blocks 40..16: reaches back to the page's 20
    expect(ids(first)).toEqual([false, Array.from({ length: 20 }, (_, i) => '0x' + (40 - i))])
    const second = extendLive(page, first, full(50))       // blocks 50..26: reaches back to 40, the newest shown
    expect(second.detached).toBe(false)
    expect(second.rows.map(t => t.block)).toEqual(Array.from({ length: 30 }, (_, i) => 50 - i))
  })

  it('detaches to the newest window when a poll does not reach back to what is shown, or past the cap', () => {
    const full = (from: number) => Array.from({ length: LIVE_TXS_ROWS }, (_, i) => v('0x' + (from - i), from - i))
    const gap = extendLive(page, EMPTY_HEAD, full(100))     // blocks 100..76: nothing between 21 and 75 is known
    expect(gap.detached).toBe(true)
    expect(gap.rows.map(t => t.block)).toEqual(full(100).map(t => t.block))
    expect(extendLive(page, gap, full(101)).rows[0].block).toBe(101)
    expect(extendLive(page, EMPTY_HEAD, full(40), 10).detached).toBe(true)
    // A short window is all the address has, so it always reaches back.
    expect(extendLive(page, EMPTY_HEAD, [v('0xe', 90)]).detached).toBe(false)
  })

  it('changes nothing before the first poll, on an empty page, or past a malformed block', () => {
    expect(extendLive(page, EMPTY_HEAD, null)).toBe(EMPTY_HEAD)
    expect(extendLive([], EMPTY_HEAD, [v('0xe', 22)])).toBe(EMPTY_HEAD)
    expect(extendLive([{ hash: '0xb', blockNumber: 'x' }], EMPTY_HEAD, [v('0xe', 22)])).toBe(EMPTY_HEAD)
  })

  it('polls as many rows as the page query returns', () => {
    expect(LIVE_TXS_ROWS).toBe(PER_PAGE)
  })
})

describe('IndexedSummary', () => {
  const html = (over: Record<string, unknown>) => renderToStaticMarkup(createElement(IndexedSummary, { tx: addressTxView(ME, tx(over)) }))

  it('says which way the tx went and links the other side', () => {
    expect(html({})).toMatch(new RegExp(`^Received from <a [^>]*href="/address/${OTHER}"`))
    expect(html({ fromAddress: ME, toAddress: OTHER })).toMatch(/^Sent to <a /)
    expect(html({ fromAddress: ME, toAddress: null })).toBe('Contract creation')
  })
})
