import { TAPE_LATEST, type TapeTuple } from './tape'

// The homepage tape, live (components/home/LiveBlockTape.tsx): it polls /api/tape and slides each new
// block onto the right end as the oldest leaves on the left. Blocks are released one at a time,
// spread over the poll interval, so the tape moves at about the pace the indexer adds them. It reads
// no clock: a visitor's wrong system time cannot stall or race it.

/** How often the page asks /api/tape for the newest blocks. */
export const LIVE_POLL_MS = 4000
/** The shortest gap between two released blocks. */
export const MIN_STEP_MS = 120

/** Both oldest first: `shown` is the tape as drawn, `queue` the blocks received but not yet on it. */
export interface LiveTape { shown: TapeTuple[]; queue: TapeTuple[] }

const byNumber = (a: TapeTuple, b: TapeTuple) => a[0] - b[0]

export function initLive(tuples: TapeTuple[]): LiveTape {
  return { shown: [...tuples].sort(byNumber).slice(-TAPE_LATEST), queue: [] }
}

/**
 * Queue the blocks newer than anything shown or queued. A payload that does not continue the tape (a
 * cached page minutes old, a tab back from the background) or a backlog of a whole tape is shown at
 * once instead: replaying it would only trail further behind. Same state back when nothing is new.
 */
export function enqueue(s: LiveTape, incoming: TapeTuple[]): LiveTape {
  const held = (s.queue.at(-1) ?? s.shown.at(-1))?.[0] ?? -Infinity
  const fresh = [...new Map(incoming.filter(b => b[0] > held).map(b => [b[0], b] as const)).values()].sort(byNumber)
  if (!fresh.length) return s
  const queue = [...s.queue, ...fresh]
  if (!s.shown.length || fresh[0][0] !== held + 1 || queue.length >= TAPE_LATEST) {
    return { shown: [...s.shown, ...queue].slice(-TAPE_LATEST), queue: [] }
  }
  return { shown: s.shown, queue }
}

/** The oldest queued block joins the tape; once the tape is full its oldest tile leaves (`left`). */
export function release(s: LiveTape): { next: LiveTape; left: TapeTuple | null } {
  if (!s.queue.length) return { next: s, left: null }
  const shown = [...s.shown, s.queue[0]]
  const left = shown.length > TAPE_LATEST ? shown.shift()! : null
  return { next: { shown, queue: s.queue.slice(1) }, left }
}

/** Wait before the next release: the queue spread over one poll interval. */
export function releaseStep(queued: number, pollMs = LIVE_POLL_MS): number {
  return Math.max(MIN_STEP_MS, pollMs / Math.max(1, queued))
}
