import type { IncomingMessage, Server, ServerResponse } from 'node:http'

/**
 * Never refused, and not counted: Render's health check (a 503 there gets the instance
 * restarted, the very thing shedding prevents) and static assets, which cost almost nothing.
 */
function isExempt(url: string | undefined): boolean {
  const path = (url ?? '').split('?', 1)[0]
  return path === '/api/ping' || path === '/api/health' || path.startsWith('/_next/static/')
}

export interface LoadShed {
  inFlight(): number
  /** Requests refused since the last call. */
  takeRefused(): number
}

/**
 * Caps the requests one process serves at once; past the cap it answers 503 at once.
 *
 * Under a scraper flood the single JS thread saturates, requests arrive a little faster than
 * it finishes them, and the backlog it accepted grows without bound: on bnbscan-web
 * 2026-12-14 in-flight requests rose from ~55 to ~140 in 9 minutes, heap with them, until the
 * memory guard exited — 48 restarts in 3 days. A fixed cap keeps the backlog, and the heap,
 * bounded. Patches `proto.emit` (pass `http.Server.prototype`) because Next creates its
 * server before instrumentation runs, and `emit` is looked up on the prototype per request.
 */
export function installLoadShed(proto: Server, max: number): LoadShed {
  let inFlight = 0
  let refused = 0
  const emit = proto.emit
  proto.emit = function (this: Server, event: string | symbol, ...args: unknown[]): boolean {
    if (event === 'request') {
      const [req, res] = args as [IncomingMessage, ServerResponse]
      if (!isExempt(req.url)) {
        if (inFlight >= max) {
          refused++
          res.writeHead(503, { 'Retry-After': '5', 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Busy. Please retry in a few seconds.\n')
          return true
        }
        inFlight++
        // 'close' fires once, on a finished response and on a client that went away.
        res.once('close', () => { inFlight-- })
      }
    }
    return emit.apply(this, [event, ...args] as Parameters<Server['emit']>)
  } as Server['emit']
  return {
    inFlight: () => inFlight,
    takeRefused: () => { const n = refused; refused = 0; return n },
  }
}
