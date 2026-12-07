import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chainConfig } from '@/lib/chain'
import { formatNativePrice, formatPercent } from '@/lib/format-compact'

// The homepage's price path: its Price and Market Cap cards read the quote lib/native-price returns, and it
// has no price chain of its own. The page is an async server component, so it is awaited for its element
// tree (nothing is rendered) and the live Price and Market Cap cards' props are read off that.
const { fetchNativeQuote } = vi.hoisted(() => ({ fetchNativeQuote: vi.fn() }))
vi.mock('@/lib/native-price', () => ({ fetchNativeQuote }))
vi.mock('@/lib/db', async () => {
  const { schema } = await import('@altscan/db')
  // db.select().from().orderBy().limit().catch(): every query answers with no rows.
  const query: Record<string, unknown> = {}
  for (const m of ['from', 'orderBy', 'limit']) query[m] = () => query
  query.catch = () => Promise.resolve([])
  return { db: { select: () => query, execute: async () => [] }, schema }
})

import HomePage from '@/app/page'

type El = { type?: { name?: string }; props?: { children?: unknown; [k: string]: unknown } }
function cards(node: unknown, out: Record<string, Record<string, unknown>> = {}) {
  if (Array.isArray(node)) node.forEach((n) => cards(n, out))
  else if (node && typeof node === 'object') {
    const el = node as El
    if ((el.type?.name === 'LivePrice' || el.type?.name === 'LiveMarketCap') && typeof el.props?.label === 'string') out[el.props.label] = el.props
    cards(el.props?.children, out)
  }
  return out
}
const home = async () => cards(await HomePage())

beforeEach(() => {
  fetchNativeQuote.mockReset()
  // The page's separate best-effort market-cap read goes to the network; none of it answers here.
  vi.stubGlobal('fetch', async () => ({ ok: false }))
})
afterEach(() => { vi.unstubAllGlobals() })

describe('HomePage price path', () => {
  const PRICE = `${chainConfig.currency} Price`
  const CAP = `${chainConfig.currency} Market Cap`

  it('shows the price and 24h change from lib/native-price', async () => {
    fetchNativeQuote.mockResolvedValue({ price: 612.5, change24h: -1.234 })
    const c = await home()
    expect(fetchNativeQuote).toHaveBeenCalledTimes(1)
    expect(fetchNativeQuote).toHaveBeenCalledWith(60) // the page's own cache window, not the lib's five minutes
    expect(c[PRICE]).toEqual({ label: PRICE, price: 612.5, change24h: -1.234 })
  })

  it('writes the price to two places with separators, and a rise with a plus sign (components/home/LivePrice.tsx)', () => {
    expect(formatNativePrice(612.5)).toBe('$612.50')
    expect(formatNativePrice(1234.5)).toBe('$1,234.50')
    expect(formatPercent(-1.234)).toBe('-1.23%')
    expect(formatPercent(2)).toBe('+2.00%')
  })

  it('derives the market cap from that price and carries its 24h change', async () => {
    fetchNativeQuote.mockResolvedValue({ price: 600, change24h: 4 })
    const cap = (await home())[CAP] as { value: number; change24h: number; supply: number }
    expect(cap.supply).toBeGreaterThan(0)
    // The live card multiplies its own price by this supply, so the page must hand down the one it used.
    expect(cap).toEqual({ label: CAP, value: 600 * cap.supply, change24h: 4, supply: cap.supply })
  })

  it('shows the price with no change line when the source gave no change, rather than "+0.00%"', async () => {
    fetchNativeQuote.mockResolvedValue({ price: 612.5, change24h: null })
    const c = await home()
    expect(c[PRICE]).toMatchObject({ price: 612.5, change24h: null })
    expect(c[CAP]).toMatchObject({ value: expect.any(Number), change24h: null })
  })

  it('labels a price it does not have: "—" and no change, never a made-up number', async () => {
    fetchNativeQuote.mockResolvedValue(null)
    const c = await home()
    expect(c[PRICE]).toMatchObject({ price: null, change24h: null })
    expect(c[CAP]).toMatchObject({ value: null, change24h: null, supply: null })
  })
})
