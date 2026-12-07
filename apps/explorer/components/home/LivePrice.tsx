'use client'
import { useSyncExternalStore } from 'react'
import { getLiveQuote, subscribeLiveLatest } from '@/lib/live-latest'
import { formatNativePrice, formatPercent } from '@/lib/format-compact'

/**
 * The homepage's Price card, live: the native price and its 24h change as /api/tape last sent them
 * (refreshed every ~10s on the server, lib/live-quote.ts), the same quote the Market Cap card
 * multiplies, so the two always agree. `price` and `change24h` are the cached page's, so the first
 * render matches the HTML, and the card goes back to them when the live quote lapses
 * (LIVE_QUOTE_MAX_MS). Same markup as the other homepage stat cards.
 */
export function LivePrice({ label, price, change24h }: { label: string; price: number | null; change24h: number | null }) {
  const quote = useSyncExternalStore(subscribeLiveLatest, getLiveQuote, () => null)
  const p = quote ? quote.price : price
  const change = quote ? quote.change24h : change24h
  return (
    <div>
      <p className="k">{label}</p>
      <p className="stat-v">{p === null ? '—' : formatNativePrice(p)}</p>
      {change !== null && (
        <p className={`stat-s ${change >= 0 ? 'text-live' : 'text-warn'}`}>{formatPercent(change)}</p>
      )}
    </div>
  )
}
