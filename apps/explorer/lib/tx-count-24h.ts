/**
 * The homepage's "24H Transactions": SUM(tx_count) over the blocks of the 24 hours up to the newest
 * block, kept current for /api/tape without re-summing the whole day (~190k blocks on BNB) every poll.
 * After one full count it moves the window: it adds the blocks newer than the last newest (a
 * primary-key range) and drops the blocks that fell out of the window (a timestamp range), two small
 * queries. A block inserted behind the newest one (an out-of-order write) is missed by that, so it
 * recounts in full every `fullEveryMs`, and whenever the newest block goes backwards (a reorg
 * unwind) or a query fails.
 */

const DAY_S = 86_400

export interface Tx24hQueries {
  /**
   * SUM(tx_count) of blocks with timestamp > `cutoff` (unix seconds) and number <= `to`: bounded by the
   * block, or a block committed since the tape was read would be counted here and again by `added`.
   */
  full(cutoff: number, to: number): Promise<number>
  /** SUM(tx_count) of blocks with `after` < number <= `to`. */
  added(after: number, to: number): Promise<number>
  /** SUM(tx_count) of blocks with `from` < timestamp <= `to` (unix seconds). */
  aged(from: number, to: number): Promise<number>
}

export function createTx24hCounter(q: Tx24hQueries, opts: { fullEveryMs?: number; clock?: () => number } = {}) {
  const fullEveryMs = opts.fullEveryMs ?? 60_000
  const clock = opts.clock ?? Date.now
  let s: { n: number; t: number; count: number; fullAt: number } | null = null
  // One computation at a time: an overlapping call would apply the same delta twice.
  let chain: Promise<unknown> = Promise.resolve()

  async function compute(n: number, t: number): Promise<number> {
    const now = clock()
    if (!s || n < s.n || now - s.fullAt >= fullEveryMs) {
      s = { n, t, count: await q.full(t - DAY_S, n), fullAt: now }
    } else if (n > s.n) {
      const [added, aged] = await Promise.all([q.added(s.n, n), q.aged(s.t - DAY_S, t - DAY_S)])
      s = { ...s, n, t, count: s.count + added - aged }
    }
    return s.count
  }

  return {
    /** The 24h count for the window ending at block `n`, timestamp `t` (unix seconds). */
    at(n: number, t: number): Promise<number> {
      const run = chain.then(() => compute(n, t)).catch(e => { s = null; throw e })
      chain = run.catch(() => {})
      return run
    },
  }
}
