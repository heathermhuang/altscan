import { NextResponse } from 'next/server'
import { checkRateLimit, clientIpBucket, rateLimitResponse } from '@/lib/api-rate-limit'
import { queryRecentTape } from '@/lib/recent-tape'
import { decodeTape } from '@/lib/tape'
import { tx24hCounter } from '@/lib/tx-count-24h-db'
import { swallow } from '@/lib/observability'

// An API route may be dynamic; a page may not (AGENTS.md: ISR only).
export const dynamic = 'force-dynamic'

/** Every open homepage polls this (lib/live-tape.ts: LIVE_POLL_MS); one query serves them all for this long. */
const FRESH_MS = 2000
interface TapeBody { tape: string; tx24h: number | null }
let memo: { at: number; flight: Promise<TapeBody> } | null = null

/** The tape, and the 24h transaction count up to its newest block (null if that count failed: the tape still goes out). */
async function queryTapeBody(): Promise<TapeBody> {
  const tape = (await queryRecentTape()) ?? ''
  const newest = decodeTape(tape).reduce<[number, number] | null>((m, [n, t]) => (!m || n > m[0] ? [n, t] : m), null)
  let tx24h: number | null = null
  if (newest) {
    try { tx24h = await tx24hCounter.at(newest[0], newest[1]) } catch (e) { swallow('api/tape tx24h', e) }
  }
  return { tape, tx24h }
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
 * GET /api/tape: the newest blocks in `encodeTape` form and the 24h transaction count up to the
 * newest one (lib/tx-count-24h.ts), for the homepage's live tape and its stat cards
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
