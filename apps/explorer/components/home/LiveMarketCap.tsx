'use client'
import { useSyncExternalStore } from 'react'
import { getLiveQuote, subscribeLiveLatest } from '@/lib/live-latest'
import { formatCompactUsd, formatPercent } from '@/lib/format-compact'

/**
 * The homepage's Market Cap card, live: the native price /api/tape sends (refreshed every ~10s on
 * the server, lib/live-quote.ts) times `supply`, the circulating supply the cached page derived its
 * own figure from (app/page.tsx: deriveMarketCap), so the live figure and the page's agree on
 * everything but the price. The 24h change is the price's, as on the page. `value` and `change24h`
 * are the cached page's, so the first render matches the HTML. Same markup as the other homepage stat cards.
 */
export function LiveMarketCap({ label, value, change24h, supply }: {
  label: string
  value: number | null
  change24h: number | null
  supply: number | null
}) {
  const quote = useSyncExternalStore(subscribeLiveLatest, getLiveQuote, () => null)
  const live = quote && supply ? { value: quote.price * supply, change24h: quote.change24h } : null
  const cap = live ?? (value === null ? null : { value, change24h })
  const change = cap?.change24h ?? null
  return (
    <div>
      <p className="k">{label}</p>
      <p className="stat-v">{cap ? formatCompactUsd(cap.value) : '—'}</p>
      {change !== null && (
        <p className={`stat-s ${change >= 0 ? 'text-live' : 'text-warn'}`}>{formatPercent(change)}</p>
      )}
    </div>
  )
}
