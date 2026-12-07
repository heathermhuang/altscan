import { describe, expect, it } from 'vitest'
import { createTx24hCounter, type Tx24hQueries } from '@/lib/tx-count-24h'

const DAY = 86_400

/** An in-memory chain: block n at time t with tx transactions; the queries are exact sums over it. */
function chain() {
  const blocks: { n: number; t: number; tx: number }[] = []
  const calls = { full: 0, added: 0, aged: 0 }
  const sum = (f: (b: { n: number; t: number }) => boolean) => blocks.filter(f).reduce((s, b) => s + b.tx, 0)
  const q: Tx24hQueries = {
    async full(cutoff, to) { calls.full++; return sum(b => b.t > cutoff && b.n <= to) },
    async added(after, to) { calls.added++; return sum(b => b.n > after && b.n <= to) },
    async aged(from, to) { calls.aged++; return sum(b => b.t > from && b.t <= to) },
  }
  const exact = (t: number) => sum(b => b.t > t - DAY)
  return { blocks, calls, q, exact }
}

describe('createTx24hCounter', () => {
  it('starts with a full count, then adds new blocks and drops aged ones without recounting', async () => {
    const c = chain()
    for (let n = 0; n < 100; n++) c.blocks.push({ n, t: n * 1000, tx: n })
    let now = 0
    const counter = createTx24hCounter(c.q, { clock: () => now })
    expect(await counter.at(99, 99_000)).toBe(c.exact(99_000))
    expect(c.calls.full).toBe(1)

    for (let n = 100; n < 110; n++) c.blocks.push({ n, t: n * 1000, tx: n })
    now = 10_000
    expect(await counter.at(109, 109_000)).toBe(c.exact(109_000))
    expect(c.calls).toEqual({ full: 1, added: 1, aged: 1 })
  })

  it('does not count a block committed after the tape was read twice', async () => {
    const c = chain()
    c.blocks.push({ n: 1, t: 100, tx: 5 }, { n: 2, t: 101, tx: 7 }) // block 2 landed after the tape showed block 1
    const counter = createTx24hCounter(c.q, { clock: () => 0 })
    expect(await counter.at(1, 100)).toBe(5)
    expect(await counter.at(2, 101)).toBe(12)
  })

  it('answers from memory when the newest block has not moved', async () => {
    const c = chain()
    c.blocks.push({ n: 1, t: 100, tx: 5 })
    const counter = createTx24hCounter(c.q, { clock: () => 0 })
    await counter.at(1, 100)
    expect(await counter.at(1, 100)).toBe(5)
    expect(c.calls).toEqual({ full: 1, added: 0, aged: 0 })
  })

  it('recounts in full once fullEveryMs has passed, so a late-inserted block cannot drift it for long', async () => {
    const c = chain()
    c.blocks.push({ n: 1, t: 100, tx: 5 }, { n: 3, t: 102, tx: 7 })
    let now = 0
    const counter = createTx24hCounter(c.q, { clock: () => now, fullEveryMs: 60_000 })
    await counter.at(3, 102)
    c.blocks.push({ n: 2, t: 101, tx: 11 }, { n: 4, t: 103, tx: 1 }) // block 2 lands late
    now = 30_000
    expect(await counter.at(4, 103)).toBe(13) // 2 is behind the counter: missed until the recount
    now = 61_000
    c.blocks.push({ n: 5, t: 104, tx: 1 })
    expect(await counter.at(5, 104)).toBe(25)
    expect(c.calls.full).toBe(2)
  })

  it('recounts in full when the newest block goes backwards (a reorg unwind)', async () => {
    const c = chain()
    c.blocks.push({ n: 1, t: 100, tx: 5 }, { n: 2, t: 101, tx: 7 })
    const counter = createTx24hCounter(c.q, { clock: () => 0 })
    await counter.at(2, 101)
    c.blocks.pop()
    expect(await counter.at(1, 100)).toBe(5)
    expect(c.calls.full).toBe(2)
  })

  it('forgets its state after a failed query, so the next call recounts', async () => {
    const c = chain()
    c.blocks.push({ n: 1, t: 100, tx: 5 })
    const counter = createTx24hCounter({ ...c.q, added: async () => { throw new Error('timeout') } }, { clock: () => 0 })
    await counter.at(1, 100)
    c.blocks.push({ n: 2, t: 101, tx: 2 })
    await expect(counter.at(2, 101)).rejects.toThrow('timeout')
    expect(await createTx24hCounter(c.q).at(2, 101)).toBe(7)
    const calls = c.calls.full
    await expect(counter.at(2, 101)).resolves.toBe(7) // recounted, not added
    expect(c.calls.full).toBe(calls + 1)
  })
})
