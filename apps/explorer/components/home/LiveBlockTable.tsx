'use client'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getLiveBlocks, subscribeLiveLatest } from '@/lib/live-latest'
import { timeAgo } from '@/lib/time-ago'
import { BlockTableView, type BlockRowView } from '@/components/blocks/BlockTableView'

/**
 * The homepage's Latest Blocks, live: the live tape's newest tiles (lib/live-latest.ts), so the list,
 * the tape and the Latest Block card always agree, with each row's age ticking. `rows` are the cached
 * page's, so the first render matches the HTML. Same markup as BlockTable, compact.
 */
export function LiveBlockTable({ rows, caption }: { rows: BlockRowView[]; caption: string }) {
  const live = useSyncExternalStore(subscribeLiveLatest, getLiveBlocks, () => null)
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  const shown = live
    ? live.map(([number, t, txCount]) => ({ number, t, txCount, ago: timeAgo(new Date(t * 1000), now ?? Date.now()) }))
    : rows
  return <BlockTableView rows={shown} caption={caption} compact now={now} />
}
