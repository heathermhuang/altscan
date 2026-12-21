import { and, asc, gte, lte } from 'drizzle-orm'
import { getDb, schema } from './db'
import { markNotEndpointFault } from './rpc-failover'

/**
 * Keeps the stored chain one chain. Endpoints can disagree near the tip, and the
 * workers fetch a batch in parallel from several of them, so without a check a
 * batch can store block N from one fork and N+1 from another. The reorg check
 * reads only the batch tail, so it never sees the splice, and the orphaned rows
 * stay for good.
 */

type Link = { number: number; hash: string; parentHash: string }

const sameHash = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Thrown by processBlock before any write: the fetched block does not fit the stored chain. */
export class BlockContinuityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BlockContinuityError'
  }
}

/** The stored rows from `lo` to `hi`, in height order. */
export async function readStoredLinks(lo: number, hi: number): Promise<Link[]> {
  try {
    return await getDb()
      .select({ number: schema.blocks.number, hash: schema.blocks.hash, parentHash: schema.blocks.parentHash })
      .from(schema.blocks)
      .where(and(gte(schema.blocks.number, lo), lte(schema.blocks.number, hi)))
      .orderBy(asc(schema.blocks.number))
  } catch (err) {
    // The database failed, not the endpoint: do not demote it.
    throw markNotEndpointFault(err)
  }
}

/**
 * Throws when `block` disagrees with a stored neighbour: a different block already
 * stored at its height, a stored parent it does not point at, or a stored child
 * that does not point at it. A height with no stored row is not checked, because a
 * neighbour still in flight in another worker is not stored yet; the batch check
 * below catches that case.
 */
export function assertFitsStoredChain(block: Link, stored: readonly Link[]): void {
  for (const s of stored) {
    if (s.number === block.number && !sameHash(s.hash, block.hash)) {
      throw new BlockContinuityError(`Block ${block.number} is ${block.hash}, but ${s.hash} is stored at that height`)
    }
    if (s.number === block.number - 1 && !sameHash(s.hash, block.parentHash)) {
      throw new BlockContinuityError(`Block ${block.number}'s parent is ${block.parentHash}, but ${s.hash} is stored at ${s.number}`)
    }
    if (s.number === block.number + 1 && !sameHash(s.parentHash, block.hash)) {
      throw new BlockContinuityError(`Block ${block.number} is ${block.hash}, but stored block ${s.number} has parent ${s.parentHash}`)
    }
  }
}

/** The lowest stored height whose parent is not the stored block below it, or null. */
export function firstBreak(rows: readonly Link[]): number | null {
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1]
    const cur = rows[i]
    if (cur.number === prev.number + 1 && !sameHash(cur.parentHash, prev.hash)) return cur.number
  }
  return null
}
