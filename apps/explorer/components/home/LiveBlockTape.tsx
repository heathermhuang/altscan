'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { BlockTapeView } from '@/components/home/BlockTape'
import { publishLiveLatest, publishLiveQuote, publishLiveTx24h, publishLiveTxs } from '@/lib/live-latest'
import type { TxRowView } from '@/components/transactions/TxTableView'
import type { TimedQuote } from '@/lib/live-quote'
import { enqueue, initLive, LIVE_POLL_MS, release, releaseStep, type LiveTape } from '@/lib/live-tape'
import { decodeTape, type TapeTuple } from '@/lib/tape'

/** Tiles still shrinking away at once, at most; an animation that never ends (a hidden tab) cannot pile them up. */
const MAX_LEAVING = 4

/**
 * The homepage tape, live. The server's tape (`tape`, from the cached page) is the first frame, so
 * the HTML is the same as before; then the page polls /api/tape and each new block slides in at the
 * right end as the oldest leaves on the left (lib/live-tape.ts paces them). Polling stops while the
 * tab is hidden, and blocks wait while the pointer or focus is on the tape, so no tile moves under
 * it. With reduced motion the tiles still update, without sliding.
 */
export function LiveBlockTape({ tape, chainName }: { tape: string; chainName: string }) {
  const live = useRef<LiveTape | null>(null)
  if (live.current === null) live.current = initLive(decodeTape(tape))
  const [shown, setShown] = useState(live.current.shown)
  const [entering, setEntering] = useState<number | null>(null)
  const [leaving, setLeaving] = useState<TapeTuple[]>([])
  // Pointer and focus hold the tape separately: the pointer leaving must not release a focused tape.
  const holds = useRef({ pointer: false, focus: false })
  const resume = useRef<() => void>(() => {})

  useEffect(() => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    let stopped = false
    let polling = false
    let pollTimer: number | undefined
    let stepTimer: number | undefined
    /** The gap between releases, set when blocks arrive: recomputed from the shrinking queue, a batch would stretch past the next poll. */
    let cadence = LIVE_POLL_MS
    /** The newest payload that arrived while the tape was held; applied when the hold ends. */
    let pending: TapeTuple[] | null = null
    const held = () => holds.current.pointer || holds.current.focus

    const step = () => {
      stepTimer = undefined
      const s = live.current!
      if (stopped || held() || document.hidden || !s.queue.length) return
      const { next, left } = release(s)
      live.current = next
      setShown(next.shown)
      setEntering(reduce ? null : next.shown.at(-1)![0])
      if (left && !reduce) setLeaving(l => [...l, left].slice(-MAX_LEAVING))
      schedule()
    }
    const schedule = () => {
      if (stepTimer === undefined && live.current!.queue.length) stepTimer = window.setTimeout(step, cadence)
    }
    const take = (tuples: TapeTuple[]) => {
      // Held, nothing changes under the pointer or focus, not even a tape shown at once (enqueue).
      if (held()) { pending = tuples; return }
      const before = live.current!
      live.current = enqueue(before, tuples)
      if (live.current.shown !== before.shown) {
        // Shown at once (lib/live-tape.ts: enqueue): nothing slides.
        setShown(live.current.shown)
        setEntering(null)
        setLeaving([])
      }
      cadence = releaseStep(live.current.queue.length)
      schedule()
    }
    const poll = async () => {
      pollTimer = undefined
      if (stopped || polling || document.hidden) return
      polling = true
      try {
        const res = await fetch('/api/tape', { cache: 'no-store' })
        if (res.ok) {
          const body: { tape?: string; tx24h?: number | null; quote?: TimedQuote | null; txs?: TxRowView[] | null } = await res.json()
          if (!stopped && body.tape) {
            const tuples = decodeTape(body.tape)
            take(tuples)
            const newest = tuples.length ? Math.max(...tuples.map(b => b[0])) : null
            if (typeof body.tx24h === 'number' && newest !== null) publishLiveTx24h(newest, body.tx24h)
            if (Array.isArray(body.txs) && body.txs.length && newest !== null) publishLiveTxs(newest, body.txs)
            if (body.quote && body.quote.price > 0) publishLiveQuote(body.quote)
          }
        }
      } catch {
        // Offline or a deploy swap: the tape holds still and the next poll tries again.
      }
      polling = false
      if (!stopped && !document.hidden) pollTimer = window.setTimeout(poll, LIVE_POLL_MS)
    }
    const onVisible = () => {
      if (document.hidden) return
      if (pollTimer === undefined) void poll()
      schedule()
    }

    resume.current = () => {
      if (held()) return
      if (pending) { const p = pending; pending = null; take(p) }
      schedule()
    }
    document.addEventListener('visibilitychange', onVisible)
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(pollTimer)
      window.clearTimeout(stepTimer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  // The Latest Block card follows the tape's newest tile (components/home/LiveLatestBlock.tsx).
  useEffect(() => {
    const b = shown.at(-1)
    if (b) publishLiveLatest(b)
  }, [shown])

  const hold = useCallback((by: 'pointer' | 'focus', on: boolean) => {
    holds.current[by] = on
    if (!on) resume.current()
  }, [])
  const onLeft = useCallback((n: number) => setLeaving(l => l.filter(b => b[0] !== n)), [])

  return (
    <div
      onMouseEnter={() => hold('pointer', true)}
      onMouseLeave={() => hold('pointer', false)}
      onFocus={() => hold('focus', true)}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hold('focus', false) }}
    >
      <BlockTapeView tuples={shown} chainName={chainName} motion={{ entering, leaving, onLeft }} />
    </div>
  )
}
