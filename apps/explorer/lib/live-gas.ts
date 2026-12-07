import type { GasView } from './gas-view'

// The last /gas view /api/gas sent (components/gas/LiveGas.tsx polls and reads it). Module state in the
// browser, read with useSyncExternalStore. Like the homepage's live parts, it only moves forward: a view
// for an older block than the one held (another web instance a block behind) is dropped.

let view: GasView | null = null
const listeners = new Set<() => void>()

export function getLiveGas(): GasView | null {
  return view
}

export function publishLiveGas(v: GasView): void {
  if (view && view.n !== null && (v.n === null || v.n < view.n)) return
  view = v
  for (const fn of listeners) fn()
}

export function subscribeLiveGas(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
