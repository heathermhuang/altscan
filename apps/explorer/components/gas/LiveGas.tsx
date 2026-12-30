'use client'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { TileStrip } from '@/components/tape/TileStrip'
import { getLiveGas, publishLiveGas, subscribeLiveGas } from '@/lib/live-gas'
import type { GasView } from '@/lib/gas-view'
import { GAS_PRESETS, feeNative, feeUsd, feeWei, parseGasLimit } from '@/lib/gas-calculator'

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

/**
 * What a transaction costs at each live tier: gas limit × gas price (lib/gas-calculator.ts). `usd` is the
 * coin's price when the page was rendered, or null when no source answered: the USD column is then left out.
 */
export function GasCalculator({ initial, currency, usd }: { initial: GasView; currency: string; usd: number | null }) {
  const view = useGasView(initial)
  const [gas, setGas] = useState(String(GAS_PRESETS[0].gas))
  const gasLimit = parseGasLimit(gas)
  return (
    <div className="mb-8 rounded-xl border border-hair bg-card p-6">
      <h2 className="mb-1 text-lg font-semibold tracking-[-0.02em] text-ink">Gas Fee Calculator</h2>
      <p className="mb-4 text-sm text-ink2">
        Fee = gas limit × gas price. A transfer of {currency} uses exactly {GAS_PRESETS[0].gas.toLocaleString('en-US')} gas; token transfers and swaps depend on the contract, so those are typical amounts.
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-2">
        {GAS_PRESETS.map(p => (
          <button
            key={p.label}
            type="button"
            aria-pressed={gas === String(p.gas)}
            onClick={() => setGas(String(p.gas))}
            className={`rounded border px-3 py-1 text-xs ${gas === String(p.gas) ? 'border-acc text-acc-ink' : 'border-hair text-ink2'}`}
          >
            {p.label}
          </button>
        ))}
        <label className="text-xs text-mut">
          <span className="mb-1 block">Gas limit</span>
          <input
            inputMode="numeric"
            value={gas}
            onChange={e => setGas(e.target.value)}
            className="w-32 rounded border border-hair bg-card px-2 py-1 font-mono text-xs text-ink focus:outline-none focus:ring-1 focus:ring-acc"
          />
        </label>
      </div>
      <dl className="ledger [--cols:3]">
        {view.tiles.map(t => {
          const fee = gasLimit === null ? null : feeWei(gasLimit, t.wei)
          return (
            <div key={t.label}>
              <dt className="k">{t.label}</dt>
              <dd className="mt-1 break-words font-mono text-xl font-semibold text-ink">{fee === null ? '—' : feeNative(fee)} <span className="font-sans text-sm font-normal text-mut">{currency}</span></dd>
              {usd !== null && <dd className="mt-0.5 text-xs text-mut">{fee === null ? '—' : feeUsd(fee, usd)}</dd>}
            </div>
          )
        })}
      </dl>
      {gasLimit === null && <p className="mt-2 text-xs text-mut">Enter a whole number of gas.</p>}
      {usd !== null && <p className="mt-2 text-xs text-mut">At {usd.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} per {currency}.</p>}
    </div>
  )
}
