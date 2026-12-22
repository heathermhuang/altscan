import { NextRequest, NextResponse } from 'next/server'
import { dbErrorMessage } from '@altscan/db'
import { db, schema } from '@/lib/db'
import { refuseNonAdmin } from '@/lib/admin-auth'
import { desc, sql } from 'drizzle-orm'
import { getCacheSizes, getTotalCacheEntries } from '@/lib/cache-registry'
import { getDataProviderHealth } from '@/lib/providers'
import { getRateLimitMapSize } from '@altscan/explorer-core'
import { GAP_SUMMARY_SQL, summarizeGapRow, completenessStatus } from '@/lib/index-gaps'

export const dynamic = 'force-dynamic'

const timeoutAfter = (ms: number) =>
  new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))

/** The two reads behind the public answer. Neither rejects: a failure is part of the answer. */
async function readChainHealth() {
  const [latest, gaps] = await Promise.all([
    Promise.race([
      db
        .select({ number: schema.blocks.number, timestamp: schema.blocks.timestamp })
        .from(schema.blocks)
        .orderBy(desc(schema.blocks.number))
        .limit(1),
      timeoutAfter(8000),
    ]).then((rows) => rows[0] ?? null).catch(() => null),
    Promise.race([db.execute(sql.raw(GAP_SUMMARY_SQL)), timeoutAfter(5000)])
      .then((rows) => ({ summary: summarizeGapRow(Array.from(rows as Iterable<Record<string, unknown>>)[0]) }))
      .catch((err: unknown) => ({ err })),
  ])
  return { latest, gaps }
}

/**
 * This endpoint is public and exempt from load shedding, so its reads are shared: one pair at a time, reused for 5 s
 * after it finishes. Failures are reused too, so a struggling database is not asked again by every request.
 */
const REUSE_MS = 5000
let shared: { reads: ReturnType<typeof readChainHealth>; doneAt: number } | null = null
function chainHealth() {
  if (!shared || Date.now() - shared.doneAt >= REUSE_MS) {
    const entry = { reads: readChainHealth(), doneAt: Infinity }
    void entry.reads.then(() => { entry.doneAt = Date.now() })
    shared = entry
  }
  return shared.reads
}

/** Table sizes and connections, for the admin view only: too expensive to run for anyone else. */
async function databaseStats(): Promise<Record<string, unknown> | null> {
  try {
    const result = await Promise.race([
      db.execute(sql`
        SELECT
          (SELECT pg_total_relation_size('transactions') +
                  pg_total_relation_size('token_transfers') +
                  pg_total_relation_size('blocks') +
                  pg_total_relation_size('logs')) as est_bytes,
          (SELECT reltuples::bigint FROM pg_class WHERE relname = 'transactions') as tx_rows,
          (SELECT reltuples::bigint FROM pg_class WHERE relname = 'token_transfers') as tt_rows,
          (SELECT reltuples::bigint FROM pg_class WHERE relname = 'blocks') as block_rows,
          (SELECT reltuples::bigint FROM pg_class WHERE relname = 'logs') as log_rows,
          (SELECT COUNT(*)::int FROM pg_stat_activity WHERE state = 'active') as active_conns,
          (SELECT COUNT(*)::int FROM pg_stat_activity) as total_conns
      `),
      timeoutAfter(5000),
    ])
    const row = Array.from(result as Iterable<Record<string, unknown>>)[0]
    return {
      sizeMB: Math.round(Number(row.est_bytes) / 1024 / 1024),
      txRows: Number(row.tx_rows),
      tokenTransferRows: Number(row.tt_rows),
      blockRows: Number(row.block_rows),
      logRows: Number(row.log_rows),
      activeConns: Number(row.active_conns),
      totalConns: Number(row.total_conns),
    }
  } catch {
    return null
  }
}

export async function GET(request: NextRequest) {
  // Detailed diagnostics need the admin secret. A refused or throttled bearer still gets the public answer.
  const isAdmin = request.headers.has('authorization') && (await refuseNonAdmin(request)) === null

  try {
    const [{ latest, gaps }, database] = await Promise.all([chainHealth(), isAdmin ? databaseStats() : null])
    // Aged on every request, not when the row was read, so a stalled indexer shows at once.
    const lagSeconds = latest
      ? Math.floor((Date.now() - new Date(latest.timestamp).getTime()) / 1000)
      : null

    // Index completeness — separate from liveness, because they fail
    // independently. The 2026-08-04→08-11 incident was a LIVE, responsive
    // indexer silently abandoning ~92,000 blocks; every existing signal here
    // stayed green. `null` means "cannot tell" (e.g. the explorer deployed ahead
    // of the indexer that creates `index_gaps`) and is deliberately NOT reported
    // as healthy.
    let completeness: Record<string, unknown>
    if ('summary' in gaps) {
      const { summary } = gaps
      completeness = {
        status: completenessStatus(summary),
        gapCount: summary.count,
        missingBlocks: summary.missingBlocks,
        oldestGapFrom: summary.oldestFromBlock,
        // Bounds the claim: `ok` means no gaps AT OR AFTER this block. It is the
        // LATER of where gap recording began and where retention currently
        // starts — blocks below the retention floor are intentionally absent, so
        // counting them would pin this red forever with nothing to fix.
        trackedFromBlock: summary.trackedFromBlock,
        // Exposed so the bound above is auditable rather than asserted.
        retentionFloorBlock: summary.retentionFloorBlock,
      }
    } else {
      // NEVER swallow this into a null that reads as "fine". A typo in the query
      // or a missing table would otherwise disable the completeness signal
      // permanently and invisibly — reproducing the exact blind spot this whole
      // block exists to close. `unknown` is explicitly not `ok`, so
      // `completeness.status != "ok"` is a usable alert rule. The reason is
      // admin-only: a raw driver message can name internal hosts.
      completeness = {
        status: 'unknown',
        ...(isAdmin ? { reason: dbErrorMessage(gaps.err).slice(0, 160) } : {}),
      }
    }

    // Public response: status + block info only
    const response: Record<string, unknown> = {
      status: 'ok',
      latestBlock: latest?.number ?? null,
      lagSeconds,
      completeness,
    }

    // Abandoned blocks degrade the PUBLIC status. This is the signal that was
    // missing: status.altscan.io polls unauthenticated, so gating it behind the
    // admin secret would reproduce exactly the blind spot being fixed.
    if (completeness?.status === 'degraded') response.status = 'degraded'
    // The chain head is the one number this endpoint exists to report. A blocks
    // read that throws, times out or returns no row must NOT read as `ok` —
    // the status page would show a healthy chain with no head. Stays HTTP 200
    // so pollers still parse the body.
    if (!latest) response.status = 'degraded'

    // Memory pressure drives the top-level status for ALL callers — the public
    // status page (status.altscan.io) polls unauthenticated and must still see
    // 'degraded' when heap is critical. Only the detailed numbers stay admin-only.
    const mem = process.memoryUsage()
    const fmt = (bytes: number) => Math.round(bytes / 1024 / 1024)
    const heapUsedMB = fmt(mem.heapUsed)
    const heapLimitMB = 1200
    const heapWarnMB = 900
    let memoryStatus: 'ok' | 'warning' | 'critical' = 'ok'
    if (heapUsedMB > heapLimitMB) memoryStatus = 'critical'
    else if (heapUsedMB > heapWarnMB) memoryStatus = 'warning'
    if (memoryStatus === 'critical') response.status = 'degraded'

    // Authenticated response: add memory, caches, DB diagnostics
    if (isAdmin) {
      const heapTotalMB = fmt(mem.heapTotal)

      const caches = getCacheSizes()
      caches['rate-limit'] = getRateLimitMapSize()

      response.memory = {
        status: memoryStatus,
        heapUsedMB,
        heapTotalMB,
        rssMB: fmt(mem.rss),
        externalMB: fmt(mem.external),
        arrayBuffersMB: fmt(mem.arrayBuffers),
      }
      response.caches = caches
      response.totalCacheEntries = getTotalCacheEntries() + getRateLimitMapSize()
      response.uptime = Math.round(process.uptime())
      response.database = database
      // Response key stays `moralis` — admin-dashboard contract.
      response.moralis = await getDataProviderHealth()
    }

    return NextResponse.json(response)
  } catch (err) {
    return NextResponse.json(
      { status: 'error', ...(isAdmin ? { message: err instanceof Error ? dbErrorMessage(err) : 'unknown' } : {}) },
      { status: 503 },
    )
  }
}
