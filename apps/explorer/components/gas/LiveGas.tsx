'use client'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { TileStrip } from '@/components/tape/TileStrip'
import { getLiveGas, publishLiveGas, subscribeLiveGas } from '@/lib/live-gas'
import type { GasView } from '@/lib/gas-view'

/** How often an open /gas page asks /api/gas for the newest view. */
export const GAS_POLL_MS = 5000

/** The newest view: the live one once /api/gas has answered, else the cached page's (`initial`), so the first render matches the HTML. */
function useGasView(initial: GasView): GasView {
  return useSyncExternalStore(subscribeLiveGas, getLiveGas, () => null) ?? initial
}

/** Polls /api/gas while the tab is visible and publishes each view (lib/live-gas.ts). Renders nothing. */
export function GasPoller() {
  useEffect(() => {
    let stopped = false
    let polling = false
    let timer: number | undefined
    const poll = async () => {
      timer = undefined
      // One request at a time: a tab hidden and shown again mid-request must not start a second loop.
      if (stopped || polling || document.hidden) return
      polling = true
      try {
        const res = await fetch('/api/gas', { cache: 'no-store' })
        if (res.ok && !stopped) publishLiveGas(await res.json())
      } catch {
        // Offline or a deploy swap: the page holds what it has and the next poll tries again.
      }
      polling = false
      if (!stopped && !document.hidden) timer = window.setTimeout(poll, GAS_POLL_MS)
    }
    const onVisible = () => { if (!document.hidden && timer === undefined) void poll() }
    timer = window.setTimeout(poll, GAS_POLL_MS)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  return null
}

/**
 * The block strip, live. While the pointer or focus is on it the strip holds still, as the homepage
 * tape does, so no tile moves under it.
 */
export function LiveGasStrip({ initial }: { initial: GasView }) {
  const view = useGasView(initial)
  const holds = useRef({ pointer: false, focus: false })
  const [held, setHeld] = useState<GasView['strip'] | null>(null)
  const hold = (by: 'pointer' | 'focus', on: boolean) => {
    holds.current[by] = on
    const any = holds.current.pointer || holds.current.focus
    setHeld(h => (any ? h ?? view.strip : null))
  }
  const strip = held ?? view.strip
  if (!strip) return null
  return (
    <div
      onMouseEnter={() => hold('pointer', true)}
      onMouseLeave={() => hold('pointer', false)}
      onFocus={() => hold('focus', true)}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hold('focus', false) }}
    >
      <TileStrip
        entry="last"
        tiles={strip.tiles}
        title={strip.title}
        stats={strip.stats}
        label={strip.label}
        legend={strip.legend}
        summary={strip.summary}
      />
    </div>
  )
}

/** Slow / Standard / Fast and the line under them, live. */
export function LiveGasTiers({ initial }: { initial: GasView }) {
  const view = useGasView(initial)
  return (
    <>
      <dl className="ledger [--cols:3] mb-2">
        {view.tiles.map(t => (
          <div key={t.label}>
            <dt className="k">{t.label}</dt>
            <dd className="mt-1 break-words font-mono text-xl font-semibold text-ink">{t.gwei}</dd>
            <dd className="mt-0.5 text-xs text-mut">Gwei · {t.basis}</dd>
          </div>
        ))}
      </dl>
      <p className="mb-8 text-xs text-mut">{view.note}</p>
    </>
  )
}

/** The headline card (the node's base fee or gas price), live. `floorGwei` is the chain's minimum, for the note under it. */
export function LiveGasCard({ initial, floorGwei }: { initial: GasView; floorGwei: string }) {
  const { card } = useGasView(initial)
  return (
    <div className="mb-8 rounded-xl border border-hair bg-card p-6">
      <h2 className="mb-3 text-lg font-semibold tracking-[-0.02em] text-ink">Current {card.label}</h2>
      <p className="font-mono text-4xl font-semibold text-ink">
        {card.gwei}
        <span className="ml-2 font-sans text-xl font-normal text-mut">Gwei</span>
      </p>
      {card.belowFloor && (
        <p className="mt-1 text-xs text-mut">
          Gas price is below the {floorGwei} Gwei minimum; transactions under it are not included.
        </p>
      )}
    </div>
  )
}
