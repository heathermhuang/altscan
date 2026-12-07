import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { eq } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { checkRateLimit, clientIpBucket, rateLimitResponse } from '@/lib/api-rate-limit'
import { fetchTxFactsFromRpc } from '@/lib/rpc-fallback'
import { isHexHash } from '@/lib/hex'
import { swallow } from '@/lib/observability'
import { createTtlCache } from '@/lib/ttl-cache'

// An API route may be dynamic; a page may not (AGENTS.md: ISR only).
export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Hashes whose page this instance dropped in the last minute. Once per hash per page `revalidate`
 * (60 s): anyone can ask about a landed tx, and an unbounded drop would let them alternate status and
 * page requests to re-render a finished page on every pair (AGENTS.md: per-request rendering OOMs).
 */
const dropped = createTtlCache<true>({ name: 'tx-status-dropped', max: 5_000, ttlMs: 60_000 })

/** Indexed, or the node has its receipt: either way it is in a block. Throws when the node fails. */
async function isPending(hash: string): Promise<boolean | null> {
  try {
    const [row] = await db.select({ hash: schema.transactions.hash }).from(schema.transactions)
      .where(eq(schema.transactions.hash, hash)).limit(1)
    if (row) return false
  } catch (e) {
    swallow('tx-status/db-lookup', e) // the node can still answer
  }
  const facts = await fetchTxFactsFromRpc(hash)
  return facts ? facts.pending : null
}

/**
 * GET /api/tx/<hash>/status: `{ pending }`, for a pending /tx page (components/tx/PendingWatch.tsx),
 * which polls it until the tx is in a block. Then the page's cached render (ISR: the pending one) is
 * dropped, at most once a minute per hash, so the refresh that follows renders the outcome. 404 when the node does not know the hash
 * (dropped or replaced). Not part of the public API.
 */
export async function GET(request: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params
  if (!isHexHash(hash)) return NextResponse.json({ error: 'Invalid hash' }, { status: 400, headers: NO_STORE })
  // Its own bucket: an open /tx page must not use up the /api/v1 budget (rl:<ip>).
  if (!(await checkRateLimit(`txstatus:${clientIpBucket(request.headers)}`))) return rateLimitResponse(NO_STORE)
  let pending: boolean | null
  try {
    pending = await isPending(hash)
  } catch {
    return NextResponse.json({ error: 'Node unavailable' }, { status: 503, headers: NO_STORE })
  }
  if (pending === null) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
  if (!pending && !dropped.get(hash)) {
    dropped.set(hash, true)
    revalidatePath(`/tx/${hash}`)
  }
  return NextResponse.json({ pending }, { headers: NO_STORE })
}
