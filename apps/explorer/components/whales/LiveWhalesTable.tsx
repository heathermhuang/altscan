'use client'
import { WhalesTableView, type LiveWhales } from './WhalesTableView'
import { useHold, useLivePoll, useNow } from '@/lib/live-hooks'

/**
 * How often an open /whales page asks for the ranking. The ranking is a cached snapshot retaken every five minutes
 * (lib/whales.ts: WHALES_REVALIDATE_SECONDS) because its query is heavy, so asking more often would only re-read
 * the same one; this picks up a new one within half a minute.
 */
export const WHALES_POLL_MS = 30_000

/** Only forward: a ranking taken no later than the one shown (another web instance's older snapshot) changes nothing. */
export function mergeLiveWhales(held: LiveWhales, next: LiveWhales): LiveWhales {
  return next.at > held.at ? next : held
}

/**
 * The /whales table for `period`, live: each newer ranking from /api/whales replaces it, and each row's age ticks.
 * It holds still while the pointer or focus is inside, so a row cannot move as it is clicked. `initial` is the
 * cached page's, so the first render matches the HTML.
 */
export function LiveWhalesTable({ initial, period, caption }: { initial: LiveWhales; period: string; caption: string }) {
  const live = useLivePoll(`/api/whales?period=${period}`, WHALES_POLL_MS, initial, mergeLiveWhales)
  const { shown, handlers } = useHold(live)
  const now = useNow()
  return (
    <div {...handlers}>
      <WhalesTableView data={shown} caption={caption} now={now} />
    </div>
  )
}
