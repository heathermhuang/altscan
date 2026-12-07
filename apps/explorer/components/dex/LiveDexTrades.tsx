'use client'
import type { ReactNode } from 'react'
import { DexTradesView, type LiveDex } from './DexTradesView'
import { LIVE_POLL_MS } from '@/lib/live-tape'
import { useHold, useLivePoll, useNow } from '@/lib/live-hooks'

/** Only forward: an answer whose newest trade is not in a later block (a web instance behind, or none) changes nothing. */
export function mergeLiveDex(held: LiveDex, next: LiveDex): LiveDex {
  return next.rows.length && next.n > held.n ? next : held
}

/**
 * Page 1 of /dex, live: the strip and the trades table from /api/dex, each row's age ticking. Both hold still while
 * the pointer or focus is inside, so a row cannot move as it is clicked. `initial` is the cached page's, so the first
 * render matches the HTML.
 */
export function LiveDexTrades({ initial, chainName, empty, above, below }: {
  initial: LiveDex
  chainName: string
  empty: { title: string; detail: string }
  above?: ReactNode
  below?: ReactNode
}) {
  const live = useLivePoll('/api/dex', LIVE_POLL_MS, initial, mergeLiveDex)
  const { shown, handlers } = useHold(live)
  const now = useNow()
  return (
    <div {...handlers}>
      <DexTradesView data={shown} chainName={chainName} empty={empty} above={above} below={below} now={now} />
    </div>
  )
}
