'use client'
import { BlockTableView, type BlockRowView } from './BlockTableView'
import { LIVE_POLL_MS } from '@/lib/live-tape'
import { useHold, useLivePoll, useNow } from '@/lib/live-hooks'

/** Page 1 of /blocks: `n` is its newest block (0 when the page has none). What /api/blocks returns. */
export interface LiveBlocks { n: number; rows: BlockRowView[] }

/** Only forward: a list whose newest block is not newer than the one held changes nothing. */
export const mergeLiveBlocks = (held: LiveBlocks, next: LiveBlocks): LiveBlocks => (next.rows.length && next.n > held.n ? next : held)

/**
 * Page 1 of /blocks, live: polls /api/blocks, with each row's age ticking. It holds still while the
 * pointer or focus is on it, so a row cannot move as it is clicked. `initial` is the cached page's,
 * so the first render matches the HTML. Same markup as BlockTable.
 */
export function LiveBlockList({ initial, caption }: { initial: LiveBlocks; caption: string }) {
  const live = useLivePoll('/api/blocks', LIVE_POLL_MS, initial, mergeLiveBlocks)
  const { shown, handlers } = useHold(live)
  const now = useNow()
  return (
    <div {...handlers}>
      <BlockTableView rows={shown.rows} caption={caption} gasBar now={now} />
    </div>
  )
}
