'use client'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getLiveTxs, subscribeLiveLatest } from '@/lib/live-latest'
import { TxTableView, type TxRowView } from '@/components/transactions/TxTableView'

/**
 * The homepage's Latest Transactions, live: the rows /api/tape sends with every poll (formatted on
 * the server, lib/tx-row-view.ts), with each row's age ticking. `rows` are the cached page's, so the
 * first render matches the HTML. Same markup as TxTable, compact.
 */
export function LiveTxTable({ rows, caption }: { rows: TxRowView[]; caption: string }) {
  const live = useSyncExternalStore(subscribeLiveLatest, getLiveTxs, () => null)
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  return <TxTableView rows={live ?? rows} caption={caption} compact now={now} />
}
