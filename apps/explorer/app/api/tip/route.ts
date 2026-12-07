import { NextResponse } from 'next/server'
import { checkRateLimit, clientIpBucket, rateLimitResponse } from '@/lib/api-rate-limit'
import { fetchChainTip } from '@/lib/chain-tip'
import { freshFor } from '@/lib/live-lists'

// An API route may be dynamic; a page may not (AGENTS.md: ISR only).
export const dynamic = 'force-dynamic'

/**
 * Every open /tx page polls this (lib/live-tape.ts: LIVE_POLL_MS); one node call serves them all for
 * this long. fetchChainTip never rejects (null when both the node and the database fail).
 */
const latest = freshFor(3000, fetchChainTip)

/**
 * GET /api/tip: the chain's newest block number (lib/chain-tip.ts), for a /tx page's live confirmation
 * count (components/tx/LiveConfirmations.tsx). Not part of the public API.
 */
export async function GET(request: Request) {
  // Its own bucket: an open /tx page must not use up the /api/v1 budget (rl:<ip>).
  if (!(await checkRateLimit(`tip:${clientIpBucket(request.headers)}`))) {
    return rateLimitResponse({ 'cache-control': 'no-store' })
  }
  return NextResponse.json({ tip: await latest() }, { headers: { 'cache-control': 'public, max-age=2' } })
}
