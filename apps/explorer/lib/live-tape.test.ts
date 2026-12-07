import { describe, expect, it } from 'vitest'
import { enqueue, initLive, LIVE_POLL_MS, MIN_STEP_MS, release, releaseStep } from '@/lib/live-tape'
import { TAPE_LATEST, type TapeTuple } from '@/lib/tape'

const t = (n: number): TapeTuple => [n, 1000 + n, 1, 50]
const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => t(from + i))
const ns = (ts: TapeTuple[]) => ts.map(b => b[0])

describe('initLive', () => {
  it('shows the newest TAPE_LATEST blocks oldest first, from tuples in any order', () => {
    const s = initLive([...run(1, TAPE_LATEST + 5)].reverse())
    expect(ns(s.shown)).toEqual(ns(run(6, TAPE_LATEST + 5)))
    expect(s.queue).toEqual([])
  })
})

describe('enqueue', () => {
  it('queues only blocks newer than anything shown or queued, oldest first and once each', () => {
    const s = enqueue(initLive(run(1, 10)), [t(12), t(9), t(11), t(12)])
    expect(ns(s.queue)).toEqual([11, 12])
    expect(ns(enqueue(s, run(10, 13)).queue)).toEqual([11, 12, 13])
  })

  it('returns the same state when nothing is new', () => {
    const s = initLive(run(1, 10))
    expect(enqueue(s, run(5, 10))).toBe(s)
  })

  it('shows a payload at once when it does not continue the tape (a stale cached page, a long-hidden tab)', () => {
    const s = enqueue(initLive(run(1, TAPE_LATEST)), run(500, 500 + TAPE_LATEST - 1))
    expect(ns(s.shown)).toEqual(ns(run(500, 500 + TAPE_LATEST - 1)))
    expect(s.queue).toEqual([])
  })

  it('shows a backlog of a whole tape at once rather than replaying it', () => {
    let s = initLive(run(1, TAPE_LATEST))
    s = enqueue(s, run(TAPE_LATEST + 1, TAPE_LATEST + 20))
    expect(s.queue).toHaveLength(20)
    s = enqueue(s, run(TAPE_LATEST + 21, TAPE_LATEST * 2))
    expect(s.queue).toEqual([])
    expect(ns(s.shown)).toEqual(ns(run(TAPE_LATEST + 1, TAPE_LATEST * 2)))
  })

  it('fills an empty tape directly', () => {
    expect(ns(enqueue(initLive([]), run(1, 3)).shown)).toEqual([1, 2, 3])
  })
})

describe('release', () => {
  it('moves the oldest queued block onto the tape and drops the oldest tile once the tape is full', () => {
    const s = enqueue(initLive(run(1, TAPE_LATEST)), run(TAPE_LATEST + 1, TAPE_LATEST + 2))
    const { next, left } = release(s)
    expect(next.shown).toHaveLength(TAPE_LATEST)
    expect(next.shown.at(-1)?.[0]).toBe(TAPE_LATEST + 1)
    expect(left?.[0]).toBe(1)
    expect(ns(next.queue)).toEqual([TAPE_LATEST + 2])
  })

  it('drops nothing while the tape is still filling', () => {
    const { next, left } = release(enqueue(initLive(run(1, 3)), [t(4)]))
    expect(ns(next.shown)).toEqual([1, 2, 3, 4])
    expect(left).toBeNull()
  })

  it('is a no-op on an empty queue', () => {
    const s = initLive(run(1, 3))
    expect(release(s)).toEqual({ next: s, left: null })
  })
})

describe('releaseStep', () => {
  it('spreads the queue over one poll interval', () => {
    expect(releaseStep(1)).toBe(LIVE_POLL_MS)
    expect(releaseStep(8)).toBe(LIVE_POLL_MS / 8)
  })

  it('never goes under MIN_STEP_MS', () => {
    expect(releaseStep(1000)).toBe(MIN_STEP_MS)
  })
})
