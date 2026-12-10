import { asc, desc, gte, lte, type SQL } from 'drizzle-orm'
import { db, schema } from './db'
import type { Filter } from './query-filter'

/**
 * The timestamp range a block range implies, so an (address, timestamp) index can start and
 * stop on it. Block timestamps never decrease, so every row in a block at or after `lo` is no
 * older than the newest block at or before `lo`, and every row at or before `hi` is no newer
 * than the oldest block at or after `hi`. Taken from the blocks around the bounds, not at
 * them, so a gap in `blocks` cannot exclude a row. Two primary-key lookups; a side with no
 * such block (below the retained floor, above the tip) gets no bound, and needs none.
 */
async function blockTimeBounds(lo: number | undefined, hi: number | undefined): Promise<{ from?: Date; to?: Date }> {
  const at = (where: SQL, order: SQL) =>
    db.select({ t: schema.blocks.timestamp }).from(schema.blocks).where(where).orderBy(order).limit(1)
  const [from, to] = await Promise.all([
    lo === undefined ? [] : at(lte(schema.blocks.number, lo), desc(schema.blocks.number)),
    hi === undefined ? [] : at(gte(schema.blocks.number, hi), asc(schema.blocks.number)),
  ])
  return { from: from[0]?.t, to: to[0]?.t }
}

/** Conditions for transactions / token_transfers: the block range, as blocks and, with a key filter, as time. */
export async function rangeConditions(
  table: typeof schema.transactions | typeof schema.tokenTransfers,
  filter: Pick<Filter, 'blockFrom' | 'blockTo' | 'blockNumber'>,
  keyed: boolean,
): Promise<SQL[]> {
  const lo = Math.max(filter.blockFrom ?? -1, filter.blockNumber ?? -1)
  const hi = Math.min(filter.blockTo ?? Infinity, filter.blockNumber ?? Infinity)
  const conditions: SQL[] = []
  if (lo >= 0) conditions.push(gte(table.blockNumber, lo))
  if (hi !== Infinity) conditions.push(lte(table.blockNumber, hi))
  if (keyed && (lo >= 0 || hi !== Infinity)) {
    const t = await blockTimeBounds(lo >= 0 ? lo : undefined, hi !== Infinity ? hi : undefined)
    if (t.from) conditions.push(gte(table.timestamp, t.from))
    if (t.to) conditions.push(lte(table.timestamp, t.to))
  }
  return conditions
}
