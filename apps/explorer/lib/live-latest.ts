import type { TapeTuple } from './tape'
import type { TimedQuote } from './live-quote'

// The newest block the live tape is showing, and the 24h transaction count and native price
// /api/tape last sent (components/home/LiveBlockTape.tsx publishes them), for the homepage's Latest
// Block, 24H Transactions and Market Cap cards (components/home/LiveLatestBlock.tsx, LiveTx24h.tsx,
// LiveMarketCap.tsx). Module state in the browser, read with useSyncExternalStore. The block only
// ever moves forward.

let latest: TapeTuple | null = null
/** Timestamp (unix seconds) of the newest published block that had transactions. */
let lastTxAt: number | null = null
let tx24h: { n: number; count: number } | null = null
let quote: TimedQuote | null = null
const listeners = new Set<() => void>()
const notify = () => { for (const fn of listeners) fn() }

export function getLiveLatest(): TapeTuple | null {
  return latest
}

export function publishLiveLatest(b: TapeTuple): void {
  if (latest && b[0] <= latest[0]) return
  latest = b
  if (b[2] > 0) lastTxAt = b[1]
  notify()
}

/** When the newest live block with transactions was mined: an empty block after it does not clear it. */
export function getLiveLastTxAt(): number | null {
  return lastTxAt
}

export function getLiveTx24h(): number | null {
  return tx24h?.count ?? null
}

/**
 * The 24h count up to block `n`. A count for an older block than the last one is dropped: each web
 * instance keeps its own counter (app/api/tape/route.ts), and polls can alternate between them.
 */
export function publishLiveTx24h(n: number, count: number): void {
  if (tx24h && (n < tx24h.n || (n === tx24h.n && count === tx24h.count))) return
  tx24h = { n, count }
  notify()
}

/**
 * How long a quote stands with no newer one arriving (the server fetches every ~10s). Past it the
 * price sources have stopped answering, so the card goes back to the page's own figure. Timed by
 * this browser's clock from when the quote arrived, not from its server `at`, so clock skew between
 * the two cannot expire a fresh quote or keep a stale one.
 */
export const LIVE_QUOTE_MAX_MS = 5 * 60_000
let quoteSeenAt = 0
let quoteExpiry: ReturnType<typeof setTimeout> | undefined

export function getLiveQuote(): TimedQuote | null {
  return quote && Date.now() - quoteSeenAt < LIVE_QUOTE_MAX_MS ? quote : null
}

/** The native price /api/tape last sent. One fetched earlier than the one held is dropped (another instance's). */
export function publishLiveQuote(q: TimedQuote): void {
  if (quote && q.at <= quote.at) return
  quote = q
  quoteSeenAt = Date.now()
  clearTimeout(quoteExpiry)
  quoteExpiry = setTimeout(notify, LIVE_QUOTE_MAX_MS) // re-render the card when it lapses
  notify()
}

export function subscribeLiveLatest(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
