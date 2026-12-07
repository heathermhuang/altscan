import { NextResponse } from 'next/server'
import { checkRateLimit, clientIpBucket, rateLimitResponse } from '@/lib/api-rate-limit'
import { db } from '@/lib/db'
import { swallow } from '@/lib/observability'
import { queryGasTape } from '@/lib/gas-tape-query'
import { queryGasTiers } from '@/lib/gas-percentiles'
import { buildGasView, readFeeRpc, type GasView } from '@/lib/gas-view'
import { withTimeout } from '@/lib/with-timeout'

// An API route may be dynamic; a page may not (AGENTS.md: ISR only).
export const dynamic = 'force-dynamic'

/** Every open /gas page polls this (components/gas/LiveGas.tsx: GAS_POLL_MS); one set of queries serves them all for this long. */
const FRESH_MS = 3000
/** The node's reading is shared longer: it is up to four RPC calls, and the free endpoints rate-limit. */
const RPC_FRESH_MS = 12000

let memo: { at: number; flight: Promise<GasView> } | null = null
let rpc: { at: number; flight: ReturnType<typeof readFeeRpc> } | null = null

function feeReading(): ReturnType<typeof readFeeRpc> {
  const now = Date.now()
  // readFeeRpc never rejects (zeros on failure), so a failed reading is kept only as long as a good one.
  if (!rpc || now - rpc.at >= RPC_FRESH_MS) rpc = { at: now, flight: readFeeRpc() }
  return rpc.flight
}

/** The same three reads as app/gas/page.tsx, uncached (this memo is the cache): the page's 45s caches would serve a stale view. */
async function queryGasView(): Promise<GasView> {
  const [tape, tiers, fee] = await Promise.all([
    queryGasTape().catch(e => { swallow('api/gas tape', e); return null }),
    withTimeout(queryGasTiers(db)).then(t => ({ t, failed: false }), e => { swallow('api/gas tiers', e); return { t: null, failed: true } }),
    feeReading(),
  ])
  return buildGasView(tape, tiers.t, tiers.failed, fee)
}

function latestGasView(): Promise<GasView> {
  const now = Date.now()
  if (!memo || now - memo.at >= FRESH_MS) {
    const flight = queryGasView()
    memo = { at: now, flight }
    // A failure is not kept: the next poll queries again.
    flight.catch(() => { if (memo?.flight === flight) memo = null })
  }
  return memo.flight
}

/**
 * GET /api/gas: the /gas page's strip, tiers and headline card, formatted (lib/gas-view.ts), for its
 * live parts (components/gas/LiveGas.tsx). Not part of the public API: its shape follows the page.
 */
export async function GET(request: Request) {
  // Its own bucket: an open /gas page must not use up the /api/v1 budget (rl:<ip>).
  if (!(await checkRateLimit(`gas:${clientIpBucket(request.headers)}`))) {
    return rateLimitResponse({ 'cache-control': 'no-store' })
  }
  try {
    return NextResponse.json(await latestGasView(), { headers: { 'cache-control': 'public, max-age=2' } })
  } catch (e) {
    swallow('api/gas', e)
    return NextResponse.json({ error: 'Gas unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } })
  }
}
