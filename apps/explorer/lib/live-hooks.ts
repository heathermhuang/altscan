import { useEffect, useRef, useState, type FocusEvent } from 'react'

// Client hooks for the live list pages (components/blocks/LiveBlockList.tsx, components/transactions/LiveTxList.tsx).

/**
 * Polls `url` every `ms` while the tab is visible and folds each body into the value: `merge(held, next)`
 * returns the new value, or `held` to keep it (an answer for an older block, from a web instance a block
 * behind). One request at a time: a tab hidden and shown again mid-request must not start a second loop.
 * Starts from `initial` (the cached page's), so the first render matches the HTML. `merge` must be stable.
 */
export function useLivePoll<T>(url: string, ms: number, initial: T, merge: (held: T, next: T) => T): T {
  const [value, setValue] = useState(initial)
  useEffect(() => {
    let stopped = false
    let polling = false
    let timer: number | undefined
    const poll = async () => {
      timer = undefined
      if (stopped || polling || document.hidden) return
      polling = true
      try {
        const res = await fetch(url, { cache: 'no-store' })
        if (res.ok) {
          const next = (await res.json()) as T
          if (!stopped) setValue(held => merge(held, next))
        }
      } catch {
        // Offline or a deploy swap: the page holds what it has and the next poll tries again.
      }
      polling = false
      if (!stopped && !document.hidden) timer = window.setTimeout(poll, ms)
    }
    const onVisible = () => { if (!document.hidden && timer === undefined) void poll() }
    timer = window.setTimeout(poll, ms)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [url, ms, merge])
  return value
}

/**
 * `value`, held still while the pointer or focus is inside the element the handlers go on, as the
 * homepage tape is: nothing moves under the pointer. Pointer and focus hold separately, so the pointer
 * leaving does not release a focused list.
 */
export function useHold<T>(value: T) {
  const holds = useRef({ pointer: false, focus: false })
  const [held, setHeld] = useState<{ v: T } | null>(null)
  const hold = (by: 'pointer' | 'focus', on: boolean) => {
    holds.current[by] = on
    const any = holds.current.pointer || holds.current.focus
    setHeld(h => (any ? h ?? { v: value } : null))
  }
  return {
    shown: held ? held.v : value,
    handlers: {
      onMouseEnter: () => hold('pointer', true),
      onMouseLeave: () => hold('pointer', false),
      onFocus: () => hold('focus', true),
      onBlur: (e: FocusEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hold('focus', false) },
    },
  }
}

/** The time (ms), ticking every second; null on the first render, so rows show the ages the server rendered. */
export function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  return now
}
