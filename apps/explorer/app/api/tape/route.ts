import { NextResponse } from 'next/server'
import { checkRateLimit, clientIpBucket, rateLimitResponse } from '@/lib/api-rate-limit'
import { queryRecentTape } from '@/lib/recent-tape'
import { decodeTape } from '@/lib/tape'
import { tx24hCounter } from '@/lib/tx-count-24h-db'
import { swallow } from '@/lib/observability'
import { fetchNativeQuote } from '@/lib/native-price'
import { createQuoteCache, type TimedQuote } from '@/lib/live-quote'
import { db, schema } from '@/lib/db'
import { desc } from 'drizzle-orm'
import { withTimeout } from '@/lib/with-timeout'
import { toTxRowView } from '@/lib/tx-row-view'
import type { TxRowView } from '@/components/transactions/TxTableView'

// An API route may be dynamic; a page may not (AGENTS.md: ISR only).
export const dynamic = 'force-dynamic'

/** Every open homepage polls this (lib/live-tape.ts: LIVE_POLL_MS); one query serves them all for this long. */
const FRESH_MS = 2000
/** How many rows the homepage's Latest Transactions shows. */
const LATEST_TXS = 7
interface TapeBody { tape: string; tx24h: number | null; quote: TimedQuote | null; txs: TxRowView[] | null }
let memo: { at: number; flight: Promise<TapeBody> } | null = null
/**
 * The native price for the Market Cap card: refreshed in the background every 10s, never awaited.
 * Uncached at the fetch (revalidate 0): this memo is the cache, and Next's would serve each price a
 * cycle late.
 */
const quotes = createQuoteCache(() => fetchNativeQuote(0), { onError: e => swallow('api/tape quote', e) })

/**
 * The tape, the 24h transaction count up to its newest block (null if that count failed: the tape
 * still goes out), the last native price quote (null until one has been fetched), and the homepage's
 * latest transactions, formatted (null if that query failed).
 */
async function queryTapeBody(): Promise<TapeBody> {
  const tape = (await queryRecentTape()) ?? ''
  const newest = decodeTape(tape).reduce<[number, number] | null>((m, [n, t]) => (!m || n > m[0] ? [n, t] : m), null)
  let tx24h: number | null = null
  if (newest) {
    try { tx24h = await tx24hCounter.at(newest[0], newest[1]) } catch (e) { swallow('api/tape tx24h', e) }
  }
  return { tape, tx24h, quote: quotes.get(), txs: await latestTxs() }
}

/** The homepage's Latest Transactions (app/page.tsx runs the same query), as TxTableView rows. */
async function latestTxs(): Promise<TxRowView[] | null> {
  try {
    const t = schema.transactions
    const rows = await withTimeout(db.select({
      hash: t.hash, fromAddress: t.fromAddress, toAddress: t.toAddress, value: t.value, status: t.status, timestamp: t.timestamp,
    }).from(t).orderBy(desc(t.timestamp)).limit(LATEST_TXS))
    const now = Date.now()
    return rows.map(tx => toTxRowView(tx, now))
  } catch (e) {
    swallow('api/tape txs', e)
    return null
  }
}

function latestTape(): Promise<TapeBody> {
  const now = Date.now()
  if (!memo || now - memo.at >= FRESH_MS) {
    const flight = queryTapeBody()
    memo = { at: now, flight }
    // A failure is not kept: the next poll queries again.
    flight.catch(() => { if (memo?.flight === flight) memo = null })
  }
  return memo.flight
}

/**
 * GET /api/tape: the newest blocks in `encodeTape` form, the 24h transaction count up to the
 * newest one (lib/tx-count-24h.ts), the native price and the latest transactions, for the homepage's
 * live tape, its stat cards and its Latest Transactions
 * (components/home/LiveBlockTape.tsx). Not part of the public API: its shape follows the tape.
 */
export async function GET(request: Request) {
  // Its own bucket: an open homepage must not use up the /api/v1 budget (rl:<ip>).
  if (!(await checkRateLimit(`tape:${clientIpBucket(request.headers)}`))) {
    return rateLimitResponse({ 'cache-control': 'no-store' })
  }
  try {
    return NextResponse.json(await latestTape(), { headers: { 'cache-control': 'public, max-age=2' } })
  } catch (e) {
    swallow('api/tape', e)
    return NextResponse.json({ error: 'Tape unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } })
  }
}
