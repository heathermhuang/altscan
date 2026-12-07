import type { TapeTuple } from './tape'

// The newest block the live tape is showing (components/home/LiveBlockTape.tsx publishes it), for
// the homepage's Latest Block card (components/home/LiveLatestBlock.tsx), so the two always agree.
// Module state in the browser, read with useSyncExternalStore; it only ever moves forward.

let latest: TapeTuple | null = null
const listeners = new Set<() => void>()

export function getLiveLatest(): TapeTuple | null {
  return latest
}

export function publishLiveLatest(b: TapeTuple): void {
  if (latest && b[0] <= latest[0]) return
  latest = b
  for (const fn of listeners) fn()
}

export function subscribeLiveLatest(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
