import type { TapeTuple } from './tape'
import type { TimedQuote } from './live-quote'
import type { TxRowView } from '@/components/transactions/TxTableView'

// The newest blocks the live tape is showing, and the 24h transaction count, native price and latest
// transactions /api/tape last sent (components/home/LiveBlockTape.tsx publishes them), for the
// homepage's stat cards, Latest Blocks and Latest Transactions (components/home/LiveLatestBlock.tsx,
// LiveTx24h.tsx, LiveMarketCap.tsx, LivePrice.tsx, LiveBlockTable.tsx, LiveTxTable.tsx). Module state in the browser, read with useSyncExternalStore. The block only
// ever moves forward.

let latest: TapeTuple | null = null
/** Timestamp (unix seconds) of the newest published block that had transactions. */
let lastTxAt: number | null = null
let tx24h: { n: number; count: number } | null = null
let quote: TimedQuote | null = null
let txs: { n: number; rows: TxRowView[] } | null = null
/** The tape's newest blocks, newest first. */
let blocks: TapeTuple[] | null = null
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

export function getLiveTxs(): TxRowView[] | null {
  return txs?.rows ?? null
}

/**
 * The latest transactions as of tape block `n`. A list for an older block than the one held is
 * dropped (another web instance a block behind), and so is one that changes nothing.
 */
export function publishLiveTxs(n: number, rows: TxRowView[]): void {
  if (txs && n < txs.n) return
  const same = txs !== null && rows.length === txs.rows.length && rows.every((r, i) => r.hash === txs!.rows[i].hash)
  txs = { n, rows: same ? txs!.rows : rows } // an unchanged list still moves the block it is held for
  if (!same) notify()
}

export function getLiveBlocks(): TapeTuple[] | null {
  return blocks
}

/**
 * The newest blocks the tape shows, newest first. Like the Latest Block card, the list only moves
 * forward: a set whose newest block is older than the one held is dropped, and so is one that
 * changes nothing.
 */
export function publishLiveBlocks(rows: TapeTuple[]): void {
  if (!rows.length) return
  if (blocks && (rows[0][0] < blocks[0][0] || (rows.length === blocks.length && rows.every((r, i) => r[0] === blocks![i][0])))) return
  blocks = rows
  notify()
}

export function subscribeLiveLatest(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
