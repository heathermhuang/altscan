import type { NativeQuote } from './native-price'

/** A native-coin quote and when it was fetched (ms), so a client can tell the newer of two. */
export type TimedQuote = NativeQuote & { at: number }

/**
 * The native price for /api/tape, without letting a slow price source hold up the tape: `get()`
 * answers at once with the last good quote and starts a refresh in the background once `ttlMs` has
 * passed (one at a time). A quote older than `maxAgeMs` is not served (every source has been failing),
 * so the page keeps its own cached figure instead of a frozen one.
 */
export function createQuoteCache(
  fetchQuote: () => Promise<NativeQuote | null>,
  opts: { ttlMs?: number; maxAgeMs?: number; clock?: () => number; onError?: (e: unknown) => void } = {},
) {
  const ttlMs = opts.ttlMs ?? 10_000
  const maxAgeMs = opts.maxAgeMs ?? 5 * 60_000
  const clock = opts.clock ?? Date.now
  let last: TimedQuote | null = null
  let triedAt = -Infinity
  let flight: Promise<void> | null = null

  function refresh(): Promise<void> {
    triedAt = clock()
    flight = fetchQuote()
      .then(q => { if (q && q.price > 0) last = { ...q, at: clock() } })
      .catch(e => opts.onError?.(e))
      .finally(() => { flight = null })
    return flight
  }

  return {
    get(): TimedQuote | null {
      if (!flight && clock() - triedAt >= ttlMs) void refresh()
      return last && clock() - last.at <= maxAgeMs ? last : null
    },
    /** The refresh in progress, for tests. */
    settled(): Promise<void> { return flight ?? Promise.resolve() },
  }
}
