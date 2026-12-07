import { sql } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { getWebProvider } from '@/lib/rpc'
import { swallow } from '@/lib/observability'

/**
 * Confirmation depth is a property of the CHAIN, not of our index. Reading
 * MAX(blocks.number) published our own indexer lag as if it were chain state —
 * the tx page under-reported confirmations by however far behind we happened to
 * be. Ask the node; fall back to the local high-water mark only if RPC is
 * unreachable, so the figure degrades rather than disappearing.
 */
export async function fetchChainTip(): Promise<number | null> {
  try {
    const provider = await getWebProvider()
    const tip = await provider.getBlockNumber()
    if (tip > 0) return tip
  } catch (e) {
    swallow('tx/chain-tip', e)
  }
  try {
    const [row] = await db.select({ max: sql<number>`MAX(number)` }).from(schema.blocks)
    return row?.max ?? null
  } catch (e) {
    swallow('tx/chain-tip-fallback', e)
    return null
  }
}
