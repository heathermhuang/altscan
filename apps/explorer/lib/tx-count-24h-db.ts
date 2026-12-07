import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { createTx24hCounter } from '@/lib/tx-count-24h'
import { withTimeout } from '@/lib/with-timeout'

const sum = async (q: ReturnType<typeof sql>) =>
  Number((Array.from(await withTimeout(db.execute(q)))[0] as { s?: unknown } | undefined)?.s ?? 0)

/** The process's 24h transaction counter over the blocks table (lib/tx-count-24h.ts). */
export const tx24hCounter = createTx24hCounter({
  full: (cutoff, to) => sum(sql`SELECT COALESCE(SUM(tx_count), 0)::bigint AS s FROM blocks WHERE timestamp > to_timestamp(${cutoff}) AND number <= ${to}`),
  added: (after, to) => sum(sql`SELECT COALESCE(SUM(tx_count), 0)::bigint AS s FROM blocks WHERE number > ${after} AND number <= ${to}`),
  aged: (from, to) => sum(sql`SELECT COALESCE(SUM(tx_count), 0)::bigint AS s FROM blocks WHERE timestamp > to_timestamp(${from}) AND timestamp <= to_timestamp(${to})`),
})
