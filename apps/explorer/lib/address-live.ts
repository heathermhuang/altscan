import { db, schema } from '@/lib/db'
import { selectByAddress } from '@/lib/address-query'
import { PER_PAGE } from '@/lib/list-pages'
import { formatCompactUsd, formatNativeToken, groupDigits } from '@/lib/format'
import { listAddress } from '@/lib/list-address'
import { getWebProvider } from '@/lib/rpc'
import { fetchNativeUsd } from '@/lib/native-price'
import { createTtlCache } from '@/lib/ttl-cache'
import { withTimeout } from '@/lib/with-timeout'
import { freshFor } from '@/lib/live-lists'
import { swallow } from '@/lib/observability'
import type { AddressBalanceView, AddressTxView, LiveAddress } from '@/app/address/[address]/LiveAddress'

// The address page's live parts (app/address/[address]/LiveAddress.tsx) in the form they draw. Built here for the
// page's render and each /api/address/<addr>/live answer, so the two cannot format a balance or a row differently.

export function addressBalanceView(wei: bigint, price: number | null): AddressBalanceView {
  const usd = price ? Number(wei) / 1e18 * price : null
  return {
    holds: groupDigits(formatNativeToken(wei, 2)),
    full: groupDigits(formatNativeToken(wei, 8)),
    // A zero balance has no USD line, as before.
    usd: usd ? `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null,
    usdCompact: usd !== null && usd >= 0.1 ? formatCompactUsd(usd) : null,
  }
}

/** A transactions row (`addr` lowercase) as the Transactions tab draws it. */
export function addressTxView(addr: string, tx: {
  hash: string
  timestamp: Date | string
  value: string
  fromAddress: string
  toAddress: string | null
  blockNumber: number
  txIndex: number
  /** false when it reverted; null or absent when not known. */
  status?: boolean | null
}): AddressTxView {
  const out = tx.fromAddress.toLowerCase() === addr
  return {
    hash: tx.hash,
    t: new Date(tx.timestamp).getTime(),
    value: tx.value,
    from: tx.fromAddress,
    to: tx.toAddress,
    block: tx.blockNumber,
    index: tx.txIndex,
    out,
    other: out ? (tx.toAddress ? listAddress(tx.toAddress) : null) : listAddress(tx.fromAddress),
    failed: tx.status === false,
  }
}

/** The price the USD figures use, read at most once a minute (the page's own read is no fresher). */
const priceNow = freshFor(60_000, () => fetchNativeUsd().catch(() => null))

/** The address's balance and its newest page of transactions, uncached. Never rejects: a part that fails is null. */
async function readLiveAddress(addr: string): Promise<LiveAddress> {
  const at = Date.now()
  const [wei, txs, price] = await Promise.all([
    getWebProvider().then(p => withTimeout(p.getBalance(addr), 8000, 'balance')).catch(() => null),
    // The page's page-1 query (selectByAddress, not `from = addr OR to = addr`: that form times out on busy addresses).
    withTimeout(selectByAddress(db, schema.transactions, addr, [], {
      order: 'desc', limit: PER_PAGE, offset: 0, tieBreak: schema.transactions.txIndex,
    }) as Promise<typeof schema.transactions.$inferSelect[]>)
      .then(rows => rows.map(t => addressTxView(addr, t)))
      .catch(e => { swallow('address-live/txns', e); return null }),
    priceNow(),
  ])
  return { at, balance: wei === null ? null : addressBalanceView(wei, price), txs }
}

/** How long one read serves every poll of an address, once it has answered. */
const FRESH_MS = 4000

/** In-flight and recent reads by address. An entry outlives its read, so a slow read never has a second stacked on it. */
const reads = createTtlCache<Promise<LiveAddress>>({ name: 'address-live', max: 2_000, ttlMs: 60_000 })

/**
 * One read per address shared by every poll (single flight): while it is in flight and for FRESH_MS after it
 * answers. An address open in many tabs costs one balance call and one query per FRESH_MS, not one per tab.
 */
export function liveAddressNow(addr: string): Promise<LiveAddress> {
  const hit = reads.get(addr)
  if (hit) return hit
  const read = readLiveAddress(addr)
  reads.set(addr, read)
  void read.then(() => { if (reads.get(addr) === read) reads.set(addr, read, FRESH_MS) })
  return read
}
