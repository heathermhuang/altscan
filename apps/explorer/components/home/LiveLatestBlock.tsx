'use client'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getLiveLatest, subscribeLiveLatest } from '@/lib/live-latest'
import { timeAgo } from '@/lib/time-ago'

/**
 * The homepage's Latest Block card, live: it follows the newest block the live tape shows
 * (lib/live-latest.ts), so the card and the tape's "latest #N" agree, and its "Xs ago" ticks.
 * `block` ([number, unix seconds]) and `ago` are the cached page's, so the first render matches
 * the HTML; once the tape publishes, the card follows it alone. Same markup as the other homepage stat cards.
 */
export function LiveLatestBlock({ block, ago }: { block: [number, number] | null; ago: string | null }) {
  const live = useSyncExternalStore(subscribeLiveLatest, getLiveLatest, () => null)
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  // Once the tape runs, only the tape: a page refresh can hand down a block the tape has not reached yet.
  const [n, unix] = live ?? block ?? [null, null]
  const sub = n === null ? null : now === null ? ago : timeAgo(new Date(unix * 1000), now)
  return (
    <div>
      <p className="k">Latest Block</p>
      <p className="stat-v">{n === null ? '—' : n.toLocaleString('en-US')}</p>
      {sub && <p className="stat-s text-mut">{sub}</p>}
    </div>
  )
}
