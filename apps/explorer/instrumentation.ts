export function register() {
  // Next.js calls register() once per runtime process. `middleware.ts` spawns
  // an Edge Runtime worker where process.memoryUsage() throws uncaughtException.
  // Guard on NEXT_RUNTIME so this only arms in the Node.js server process.
  if (process.env.NEXT_RUNTIME !== 'nodejs') return

  if (process.env.NODE_ENV === 'production') {
    // Graceful restart threshold: exit cleanly before V8 SIGABRT (exit 134).
    // --max-old-space-size is 1536MB; we bail at ~80% to leave headroom for GC.
    const HEAP_LIMIT_MB = 1000       // bail at ~80% of 1280MB max-old-space-size
    const HEAP_WARN_MB = 800         // warn threshold — log cache sizes for diagnostics
    const CHECK_INTERVAL_MS = 15_000 // check every 15s (was 30s) for faster detection

    // Track heap trend — detect sustained growth even below threshold
    let prevHeapMB = 0
    let growthStreak = 0             // consecutive checks where heap grew
    const GROWTH_STREAK_LIMIT = 6    // 6 × 15s = 90s of sustained growth → force GC hint

    setInterval(() => {
      const mem = process.memoryUsage()
      const heapMB = Math.round(mem.heapUsed / 1024 / 1024)
      const fmt = (bytes: number) => `${Math.round(bytes / 1024 / 1024)}MB`

      // Track growth trend
      if (heapMB > prevHeapMB + 5) {
        growthStreak++
      } else {
        growthStreak = 0
      }
      prevHeapMB = heapMB

      // Normal log every check
      console.log(
        `[mem] rss=${fmt(mem.rss)} heap=${fmt(mem.heapUsed)}/${fmt(mem.heapTotal)} ext=${fmt(mem.external)} arr=${fmt(mem.arrayBuffers)} trend=${growthStreak > 0 ? `+${growthStreak}` : 'stable'}`
      )

      // Warning threshold — log extra diagnostics
      if (heapMB > HEAP_WARN_MB) {
        console.warn(`[mem] WARNING: heap ${heapMB}MB above ${HEAP_WARN_MB}MB warning threshold`)
        // Lazy-import to avoid loading cache-registry at startup
        import('./lib/cache-registry').then(({ getCacheSizes }) => {
          const sizes = getCacheSizes()
          console.warn(`[mem] Cache sizes: ${JSON.stringify(sizes)}`)
        }).catch(() => { /* ignore */ })
      }

      // Sustained growth detection — try to trigger GC before hard limit
      if (growthStreak >= GROWTH_STREAK_LIMIT && heapMB > HEAP_WARN_MB) {
        console.warn(`[mem] Sustained heap growth for ${growthStreak * CHECK_INTERVAL_MS / 1000}s at ${heapMB}MB — attempting GC`)
        if (global.gc) {
          global.gc()
          growthStreak = 0
        }
      }

      // Hard limit — graceful exit before SIGABRT
      if (heapMB > HEAP_LIMIT_MB) {
        console.error(`[mem] CRITICAL: heap ${heapMB}MB exceeds ${HEAP_LIMIT_MB}MB — exiting NOW to avoid SIGABRT`)
        // Exit synchronously — async chains can fail under memory pressure
        process.exit(0)
      }
    }, CHECK_INTERVAL_MS)

    // Normal in-flight is ~3–5 (bnbscan-web, 2026-12-16/17); the 12-14 flood ran 55 → 140 to a crash.
    const MAX_IN_FLIGHT = 32
    // Repeats the guard above as an `if` webpack can resolve at build time, so the Edge
    // bundle never tries to resolve node:http (the early return does not stop that).
    if (process.env.NEXT_RUNTIME === 'nodejs') {
      import('node:http').then(({ default: http }) =>
        import('./lib/load-shed').then(({ installLoadShed }) => {
          const shed = installLoadShed(http.Server.prototype, MAX_IN_FLIGHT)
          setInterval(() => {
            const refused = shed.takeRefused()
            if (refused > 0) console.warn(`[shed] refused ${refused} requests in 60s (cap ${MAX_IN_FLIGHT}, in flight ${shed.inFlight()})`)
          }, 60_000).unref()
        }),
      ).catch((err) => {
        console.error(`[shed] load shedding NOT installed: ${err instanceof Error ? err.message : err}`)
      })
    }

    // Next never evicts its per-path ISR cache-control map; crawlers grow it by
    // thousands of paths an hour. See lib/isr-cache-controls-cap.ts.
    const ISR_CACHE_CONTROLS_MAX = 10_000 // ~3.3 MB; the page LRU holds far fewer
    import('./lib/isr-cache-controls-cap').then(({ loadIsrCacheControls, trimOldest }) =>
      loadIsrCacheControls().then((map) => {
        setInterval(() => {
          const trimmed = trimOldest(map, ISR_CACHE_CONTROLS_MAX)
          if (trimmed > 0) console.log(`[isr-cap] trimmed ${trimmed} cache-control entries (cap ${ISR_CACHE_CONTROLS_MAX})`)
        }, 60_000).unref()
      }),
    ).catch((err) => {
      console.error(`[isr-cap] cannot reach Next's ISR cache-control map — it is UNBOUNDED: ${err instanceof Error ? err.message : err}`)
    })
  }
}
