'use client'
import { timeAgo } from '@/lib/time-ago'
import { useNow } from '@/lib/live-hooks'

/**
 * The /tx Age line, ticking every second. `at` is the tx's time (ms); `initial` is the age the server
 * rendered, shown until the first tick so the first render matches the cached HTML.
 */
export function LiveAge({ at, initial }: { at: number; initial: string }) {
  const now = useNow()
  return <>{now === null ? initial : timeAgo(new Date(at), now)}</>
}
