import { NextResponse } from 'next/server'
import { checkRateLimit, clientIpBucket, rateLimitResponse } from '@/lib/api-rate-limit'
import { swallow } from '@/lib/observability'
import { freshFor, queryLiveTxs } from '@/lib/live-lists'

// An API route may be dynamic; a page may not (AGENTS.md: ISR only).
export const dynamic = 'force-dynamic'

/** Every open /txs page polls this (lib/live-tape.ts: LIVE_POLL_MS); one query serves them all for this long. */
const latest = freshFor(2000, queryLiveTxs)

/**
 * GET /api/txs: page 1 of /txs, formatted (lib/live-lists.ts), for its live list
 * (components/transactions/LiveTxList.tsx). Not part of the public API: its shape follows the page.
 */
export async function GET(request: Request) {
  // Its own bucket: an open /txs page must not use up the /api/v1 budget (rl:<ip>).
  if (!(await checkRateLimit(`txs:${clientIpBucket(request.headers)}`))) {
    return rateLimitResponse({ 'cache-control': 'no-store' })
  }
  try {
    return NextResponse.json(await latest(), { headers: { 'cache-control': 'public, max-age=2' } })
  } catch (e) {
    swallow('api/txs', e)
    return NextResponse.json({ error: 'Transactions unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } })
  }
}
