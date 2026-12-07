'use client'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getLiveLatest, getLiveTx24h, subscribeLiveLatest } from '@/lib/live-latest'
import { timeAgo } from '@/lib/time-ago'

/**
 * The homepage's 24H Transactions card, live: the count /api/tape sends with every poll (it is kept
 * current per block on the server, lib/tx-count-24h.ts), and "last Xs ago" from the newest block on
 * the live tape that has transactions, ticking. `count` and `last` are the cached page's (unix seconds
 * and its rendered text), so the first render matches the HTML. Same markup as the page's StatCard.
 */
export function LiveTx24h({ count, last, lastText }: { count: number | null; last: number | null; lastText: string | null }) {
  const liveCount = useSyncExternalStore(subscribeLiveLatest, getLiveTx24h, () => null)
  const liveBlock = useSyncExternalStore(subscribeLiveLatest, getLiveLatest, () => null)
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  const n = liveCount ?? count
  const lastAt = liveBlock && liveBlock[2] > 0 && (last === null || liveBlock[1] >= last) ? liveBlock[1] : last
  const sub = lastAt === null ? null : now === null ? lastText : `last ${timeAgo(new Date(lastAt * 1000), now)}`
  return (
    <div>
      <p className="k">24H Transactions</p>
      <p className="stat-v">{n === null ? '—' : n.toLocaleString('en-US')}</p>
      {sub && <p className="stat-s text-mut">{sub}</p>}
    </div>
  )
}
