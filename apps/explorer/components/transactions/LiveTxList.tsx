'use client'
import type { ReactNode } from 'react'
import { TxTableView, type TxRowView } from './TxTableView'
import { BlockStrip } from '@/components/tape/BlockStrip'
import { LIVE_POLL_MS } from '@/lib/live-tape'
import { useHold, useLivePoll, useNow } from '@/lib/live-hooks'
import type { StripTx } from '@/lib/tape'

/**
 * Page 1 of /txs: `n` is its newest row's block (0 when the page has none), `strip` that block's
 * transactions for the block strip (`n` is the block it draws). What /api/txs returns.
 */
export interface LiveTxs { n: number; rows: TxRowView[]; strip: { n: number; txs: StripTx[]; gasLimit: number } | null }

/**
 * Only forward: a page for an older block changes nothing. A newer block the strip cannot draw (partly
 * indexed, or the lookup failed) keeps the strip it has: a missing band would only flicker. A page for
 * the same block changes only a strip that is not yet that block's, so a failed lookup recovers.
 */
export function mergeLiveTxs(held: LiveTxs, next: LiveTxs): LiveTxs {
  if (!next.rows.length || next.n < held.n) return held
  if (next.n > held.n) return { ...next, strip: next.strip ?? held.strip }
  return next.strip && held.strip?.n !== next.n ? { ...held, strip: next.strip } : held
}

/**
 * Page 1 of /txs, live: the newest block's strip and the table, from /api/txs, with each row's age
 * ticking. Both hold still while the pointer or focus is on either, so a row cannot move as it is
 * clicked. `initial` is the cached page's, so the first render matches the HTML. `children` go under
 * the table (the pagination).
 */
export function LiveTxList({ initial, caption, chainName, children }: {
  initial: LiveTxs
  caption: string
  chainName: string
  children?: ReactNode
}) {
  const live = useLivePoll('/api/txs', LIVE_POLL_MS, initial, mergeLiveTxs)
  const { shown, handlers } = useHold(live)
  const now = useNow()
  const { strip } = shown
  return (
    <div {...handlers}>
      {strip && <BlockStrip txs={strip.txs} blockNumber={strip.n} gasLimit={strip.gasLimit} chainName={chainName} />}
      <div className={`max-w-7xl mx-auto px-4 pb-8${strip ? ' pt-6' : ''}`}>
        <TxTableView rows={shown.rows} caption={caption} now={now} />
        {children}
      </div>
    </div>
  )
}
