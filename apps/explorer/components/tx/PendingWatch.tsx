'use client'
import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { LIVE_POLL_MS } from '@/lib/live-tape'
import { useLivePoll } from '@/lib/live-hooks'

export interface TxStatus { pending: boolean }

/**
 * Keeps the first answer that the tx is in a block, and each later one (a new object every poll): the
 * refresh it triggers is retried on every poll until the page that replaces this one renders the outcome.
 */
export const mergeTxStatus = (held: TxStatus, next: TxStatus): TxStatus => (next.pending ? held : next)

/**
 * On a pending /tx page: polls /api/tx/<hash>/status and, once the tx is in a block, refreshes the page
 * so it renders the outcome (status, block, age, fee) with no reload. The page then has no PendingWatch.
 */
export function PendingWatch({ hash }: { hash: string }) {
  const router = useRouter()
  const status = useLivePoll(`/api/tx/${hash}/status`, LIVE_POLL_MS, { pending: true }, mergeTxStatus)
  useEffect(() => {
    if (!status.pending) router.refresh()
  }, [status, router])
  return null
}
