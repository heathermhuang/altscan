'use client'
import { formatNumber } from '@/lib/format-compact'
import { LIVE_POLL_MS } from '@/lib/live-tape'
import { useLivePoll } from '@/lib/live-hooks'

/** What /api/tip returns: the chain's newest block, null when it could not be read. */
export interface ChainTip { tip: number | null }

/** Only forward: a tip older than the one held (another web instance's node a block behind) changes nothing. */
export const mergeChainTip = (held: ChainTip, next: ChainTip): ChainTip =>
  next.tip !== null && (held.tip === null || next.tip > held.tip) ? next : held

/** "N Confirmations" for a tx in `blockNumber`, or null when there are none to show. */
export function confirmationsText(tip: number | null, blockNumber: number): string | null {
  const n = tip === null ? 0 : tip - blockNumber
  return n > 0 ? `${formatNumber(n)} Confirmations` : null
}

/**
 * A /tx page's confirmation count, live: it polls /api/tip and counts from the newest chain tip, so the
 * number climbs as blocks are mined instead of standing at what the cached page was rendered with.
 * `tip` is the page's, so the first render matches the HTML. Renders the line under the Block fact,
 * or nothing.
 */
export function LiveConfirmations({ blockNumber, tip }: { blockNumber: number; tip: number | null }) {
  const live = useLivePoll('/api/tip', LIVE_POLL_MS, { tip }, mergeChainTip)
  const text = confirmationsText(live.tip, blockNumber)
  return text ? <dd className="mt-0.5 break-words text-xs text-mut">{text}</dd> : null
}
