import { RETRIEVAL_ALLOWED } from './bot-policy'
import { createTtlCache } from './ttl-cache'

// Imported by middleware.ts (Edge runtime): no Node APIs here.

/**
 * Caps how fast one client opens transaction and address pages, the two that cost the most to
 * render. A scraper on residential IPs carries Cloudflare clearance and a real Chrome UA, so neither
 * the edge challenge nor bot-policy.ts sees it, but it keeps opening these pages for as long as it
 * is served. The window is long because the pace is adjustable: refused at 30 a minute, it spread
 * over more IPs at ~15 a minute each and was served again (bnbscan.com, 2026-12-24). Of ~9,300
 * other clients in the week before, 97% never opened more than 30 in ten minutes.
 *
 * /blocks/ is left out on purpose: the homepage's live tape prefetches a block link per new block,
 * so an idle visitor sends dozens a minute. For the same reason links to the limited pages set
 * prefetch={false} (pinned by page-limit.test.ts).
 */
export const PAGE_LIMIT = 40
export const PAGE_WINDOW_MS = 10 * 60_000
/** Past the limit a client waits this long. Longer than the window, or a steady scraper is served in half of them. */
export const PAGE_PENALTY_MS = 30 * 60_000
export const PAGE_LIMIT_MAX_CLIENTS = 10_000

const LIMITED_PREFIXES = ['/tx/', '/address/']

// Welcome crawlers that index many pages from one IP. A UA can be forged; a scraper that does so is
// back to today's behaviour, held by the in-flight cap in load-shed.ts.
const EXEMPT_UAS = [...RETRIEVAL_ALLOWED, 'Googlebot', 'bingbot'].map((ua) => ua.toLowerCase())

export function isPageLimited(pathname: string, ua: string | null): boolean {
  if (!LIMITED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return false
  const normalized = (ua ?? '').toLowerCase()
  return !EXEMPT_UAS.some((bot) => normalized.includes(bot))
}

// Per process, not Redis: each web service runs one instance, and a flood should not cost a
// round trip per request. Unnamed, because middleware has its own module instances: the
// cache-registry it could register with is not the one /api/health reads.
const clients = createTtlCache<{ count: number; until: number }>({ max: PAGE_LIMIT_MAX_CLIENTS, ttlMs: PAGE_WINDOW_MS })

export interface PageVerdict {
  /** 0 when the page may be served. */
  retryAfterSeconds: number
  /** True only on the request that starts a penalty, so a flood logs one line per client. */
  started: boolean
}

export function takePage(client: string): PageVerdict {
  const now = Date.now()
  const entry = clients.get(client)
  if (!entry) {
    clients.set(client, { count: 1, until: now + PAGE_WINDOW_MS })
    return { retryAfterSeconds: 0, started: false }
  }
  entry.count++
  if (entry.count <= PAGE_LIMIT) return { retryAfterSeconds: 0, started: false }
  const started = entry.count === PAGE_LIMIT + 1
  if (started) {
    entry.until = now + PAGE_PENALTY_MS
    clients.set(client, entry, PAGE_PENALTY_MS)
  }
  return { retryAfterSeconds: Math.ceil((entry.until - now) / 1000), started }
}
