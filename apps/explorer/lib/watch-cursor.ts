import { isLowerHexAddress, isLowerHexHash } from './hex'
/**
 * A position in the wallet-watch feed: the last event served, or the end of a block.
 *
 * Events sort by (block, kind, index, watched, item): native transfers (kind 0, by tx_index) before token
 * transfers (kind 1, by log_index), then by watched address, since one transfer between two watched
 * addresses is served once for each, then by token id (`t`, a decimal string; NO_ITEM when there is none),
 * since one TransferBatch log is one transfer per token id. kind 2 means "past every event of block b".
 * `h` is block b's hash when the cursor was issued: if it no longer matches, a reorg replaced the block
 * and the feed rewinds.
 *
 * Opaque to clients: base64url of a JSON array. Decoding is strict, since the fields go into SQL.
 */
export type WatchCursor = { b: number; h: string; k: 0 | 1 | 2; i: number; w: string; t: string }

export const END_OF_BLOCK = 2
/** The item key of a row with no token id: native transfers and fungible tokens. Below every uint256. */
export const NO_ITEM = '-1'
/** 2^256, above every uint256 token id: the item key of a cursor issued before token ids joined the key. */
export const PAST_EVERY_ITEM = (2n ** 256n).toString()
/** -1, or a non-negative integer of at most 78 digits (token_id is numeric(78,0)). */
const ITEM = /^(?:-1|0|[1-9][0-9]{0,77})$/

export function encodeWatchCursor(c: WatchCursor): string {
  return Buffer.from(JSON.stringify([c.b, c.h, c.k, c.i, c.w, c.t])).toString('base64url')
}

export function decodeWatchCursor(s: string): WatchCursor | null {
  if (s.length > 512) return null
  let v: unknown
  try {
    v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  // Five fields: issued before the token id joined the key, when a log was one row, so it meant past all of it.
  if (!Array.isArray(v) || (v.length !== 5 && v.length !== 6)) return null
  const [b, h, k, i, w, t = PAST_EVERY_ITEM] = v as unknown[]
  if (!Number.isSafeInteger(b) || (b as number) < 0) return null
  if (typeof h !== 'string' || !isLowerHexHash(h)) return null
  if (k !== 0 && k !== 1 && k !== 2) return null
  // tx_index / log_index are int4 columns: a larger forged index would make the SQL comparison error.
  if (!Number.isSafeInteger(i) || (i as number) < 0 || (i as number) > 2147483647) return null
  if (typeof w !== 'string' || !(w === '' || isLowerHexAddress(w))) return null
  if (typeof t !== 'string' || !ITEM.test(t)) return null
  return { b: b as number, h, k, i: i as number, w, t }
}
