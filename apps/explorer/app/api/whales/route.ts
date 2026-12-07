import { NextResponse } from 'next/server'
import { checkRateLimit, clientIpBucket, rateLimitResponse } from '@/lib/api-rate-limit'
import { swallow } from '@/lib/observability'
import { chainConfig } from '@/lib/chain'
import { fetchWhales, parseWhalePeriod } from '@/lib/whales'
import { liveWhalesFrom } from '@/lib/whales-live'

// An API route may be dynamic; a page may not (AGENTS.md: ISR only).
export const dynamic = 'force-dynamic'

/**
 * GET /api/whales?period=: the /whales ranking for that period, formatted (lib/whales-live.ts), for its live table
 * (components/whales/LiveWhalesTable.tsx). It reads the page's own cached ranking, so polling adds no queries.
 * Not part of the public API: its shape follows the page.
 */
export async function GET(request: Request) {
  // Its own bucket: an open /whales page must not use up the /api/v1 budget (rl:<ip>).
  if (!(await checkRateLimit(`whales:${clientIpBucket(request.headers)}`))) {
    return rateLimitResponse({ 'cache-control': 'no-store' })
  }
  try {
    const period = parseWhalePeriod(new URL(request.url).searchParams.get('period'))
    const { nativeMinWei, wrapped, stablecoins } = chainConfig.whales
    const ranking = await fetchWhales(period, nativeMinWei, [wrapped, ...stablecoins])
    return NextResponse.json(liveWhalesFrom(ranking), { headers: { 'cache-control': 'public, max-age=15' } })
  } catch (e) {
    swallow('api/whales', e)
    return NextResponse.json({ error: 'Whale transfers unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } })
  }
}
