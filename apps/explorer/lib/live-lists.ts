import { desc } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { PER_PAGE } from '@/lib/list-pages'
import { getBlockStrip, type BlockStripData } from '@/lib/block-strip'
import { toBlockRowView } from '@/components/blocks/BlockTable'
import { toTxRowView, type TxRowSource } from '@/lib/tx-row-view'
import { withTimeout } from '@/lib/with-timeout'
import type { LiveBlocks } from '@/components/blocks/LiveBlockList'
import type { LiveTxs } from '@/components/transactions/LiveTxList'

// Page 1 of /blocks and /txs in the form their live lists draw. Built here for both the page's first
// render (from its cached rows) and each /api/blocks and /api/txs answer (from a fresh query), so the
// two cannot format a row differently.

type BlockSource = Parameters<typeof toBlockRowView>[0]

export function liveBlocksFrom(blocks: BlockSource[], now = Date.now()): LiveBlocks {
  return { n: blocks[0]?.number ?? 0, rows: blocks.map(b => toBlockRowView(b, now)) }
}

/**
 * The newest block among `txs` (0 for none): the list's key and the block its strip draws. Not the first
 * row's: rows are newest first by timestamp, and on BNB several blocks share a second.
 */
export function newestBlockOf(txs: { blockNumber: number }[]): number {
  return txs.reduce((m, t) => Math.max(m, t.blockNumber), 0)
}

/** `strip` is block `newestBlockOf(txs)`'s. */
export function liveTxsFrom(txs: (TxRowSource & { blockNumber: number })[], strip: BlockStripData | null, now = Date.now()): LiveTxs {
  const n = newestBlockOf(txs)
  return { n, rows: txs.map(tx => toTxRowView(tx, now)), strip: strip && n ? { n, ...strip } : null }
}

/** Page 1 of /blocks, uncached: the same order as lib/list-pages.ts, without the page count. */
export async function queryLiveBlocks(): Promise<LiveBlocks> {
  const b = schema.blocks
  const rows = await withTimeout(db.select({
    number: b.number, timestamp: b.timestamp, miner: b.miner, txCount: b.txCount, gasUsed: b.gasUsed, gasLimit: b.gasLimit,
  }).from(b).orderBy(desc(b.number)).limit(PER_PAGE))
  return liveBlocksFrom(rows)
}

/** Page 1 of /txs, uncached, and the strip of its newest row's block (null if that block cannot be drawn). */
export async function queryLiveTxs(): Promise<LiveTxs> {
  const t = schema.transactions
  const rows = await withTimeout(db.select({
    hash: t.hash, blockNumber: t.blockNumber, fromAddress: t.fromAddress, toAddress: t.toAddress, value: t.value, status: t.status, timestamp: t.timestamp,
  }).from(t).orderBy(desc(t.timestamp)).limit(PER_PAGE))
  // getBlockStrip never rejects (null on failure); the timeout only bounds how long this answer waits for it.
  const n = newestBlockOf(rows)
  const strip = n ? await withTimeout(getBlockStrip(n)).catch(() => null) : null
  return liveTxsFrom(rows, strip)
}

/**
 * One query shared by every poll (single flight): while it is in flight, however long that takes, and
 * for `ms` after it started once it has answered. A page open in many tabs costs one query per `ms`, not
 * one per tab, and a slow database never gets a second read stacked on the first. A failure is not kept:
 * the next poll queries again.
 */
export function freshFor<T>(ms: number, query: () => Promise<T>): () => Promise<T> {
  let memo: { at: number; flight: Promise<T>; settled: boolean } | null = null
  return () => {
    const now = Date.now()
    if (!memo || (memo.settled && now - memo.at >= ms)) {
      const m = { at: now, flight: query(), settled: false }
      memo = m
      m.flight.then(() => { m.settled = true }, () => { if (memo === m) memo = null })
    }
    return memo.flight
  }
}
