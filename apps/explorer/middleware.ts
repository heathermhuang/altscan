import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { isTrainingBot, HEAVY_PATH_PREFIXES } from '@/lib/bot-policy'
import { isPageLimited, takePage } from '@/lib/page-limit'
import { allowedOrigins, corsHeaders } from '@/lib/cors'
import { CLOUDFLARE_RANGES } from '@altscan/explorer-core/cloudflare-ranges'

/**
 * Minimal middleware — request-level bot throttling + abuse-source IP block.
 *
 * NOTE: Next.js middleware runs in Edge Runtime. process.memoryUsage() and
 * other Node.js APIs are NOT available here. All memory monitoring is handled
 * by instrumentation.ts which runs in the Node.js server process.
 *
 * Three layers:
 *   1. IP CIDR denylist — hard 403 for sustained-abuse source networks. Added
 *      after a 47.79.0.0/16 (Alibaba Cloud HK) botnet OOM-killed bnbscan-web
 *      in a multi-hour loop while spoofing real Chrome UAs (UA-based throttle
 *      below could not see it). Short-circuits before any route work.
 *   2. UA-based throttle — AI training/bulk-corpus crawlers that ignore
 *      robots.txt get 429 on heavy list pages. The UA lists live in
 *      lib/bot-policy.ts (single source of truth shared with robots.txt);
 *      search engines and AI retrieval agents are deliberately not throttled.
 *   3. Per-client page limit — 429 for a client opening transaction and address
 *      pages far faster than a person does (lib/page-limit.ts).
 *
 * Real users on residential IPs and unlisted UA families are unaffected.
 */
function ipToInt(ip: string): number {
  const parts = ip.split('.')
  if (parts.length !== 4) return 0
  let n = 0
  for (const p of parts) {
    const x = parseInt(p, 10)
    if (Number.isNaN(x) || x < 0 || x > 255) return 0
    n = ((n << 8) | x) >>> 0
  }
  return n
}

function parseCidr(cidr: string): { network: number; mask: number } {
  const [ip, bitsStr] = cidr.split('/')
  const bits = parseInt(bitsStr ?? '32', 10)
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
  const network = ipToInt(ip ?? '') & mask
  return { network, mask }
}

// IPv4 CIDR denylist. Block ranges that have produced sustained, high-volume
// abuse with no legitimate-user footprint. Keep this list short and targeted.
const BLOCKED_IPV4_CIDRS = [
  // Alibaba Cloud HK — sustained Chrome-spoofing scraper, May 2026 incident.
  '47.79.0.0/16',
].map(parseCidr)

// Parse an IPv6 address to a 128-bit integer, or null if it isn't one. Forms
// with an embedded IPv4 tail (::ffff:1.2.3.4) return null and are never blocked.
function ipv6ToBigInt(ip: string): bigint | null {
  const halves = ip.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = 8 - head.length - tail.length
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null
  let n = 0n
  for (const g of [...head, ...Array<string>(fill).fill('0'), ...tail]) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null
    n = (n << 16n) | BigInt(parseInt(g, 16))
  }
  return n
}

function parseCidr6(cidr: string): { network: bigint; mask: bigint } {
  const [ip, bitsStr] = cidr.split('/')
  const bits = BigInt(parseInt(bitsStr ?? '128', 10))
  const mask = ((1n << bits) - 1n) << (128n - bits)
  const network = (ipv6ToBigInt(ip ?? '') ?? 0n) & mask
  return { network, mask }
}

const BLOCKED_IPV6_CIDRS = [
  // Rotating IPv6 proxy pools (leased /29s) — ~4,000 IPs at ~1 request each
  // flooded uncached /tx/ pages and crashed ethscan-web, Oct 2026 incident.
  // Announced by AS214483 (RapidSeedbox leases):
  '2a10:4a00::/29',
  '2a10:7b00::/29',
  '2a12:f540::/29',
  '2a13:f40::/29',
  // Announced by AS62610 (Pilo IP, Nuba IP, MB Eisina, Xantho leases):
  '2a01:f2c0::/29',
  '2a11:c40::/29',
  '2a12:da80::/29',
  '2a13:dcc0::/29',
].map(parseCidr6)

// Cloudflare's edges, matched with the parsers above: this Edge-runtime file has no node:net.
const CLOUDFLARE_IPV4_CIDRS = CLOUDFLARE_RANGES.filter(r => !r.includes(':')).map(parseCidr)
const CLOUDFLARE_IPV6_CIDRS = CLOUDFLARE_RANGES.filter(r => r.includes(':')).map(parseCidr6)

function isCloudflarePeer(ip: string): boolean {
  if (ip.includes(':')) {
    const n6 = ipv6ToBigInt(ip)
    return n6 !== null && CLOUDFLARE_IPV6_CIDRS.some(({ network, mask }) => (n6 & mask) === network)
  }
  const n = ipToInt(ip)
  return n !== 0 && CLOUDFLARE_IPV4_CIDRS.some(({ network, mask }) => (n & mask) === network)
}

/**
 * The visitor's IP, by the rule explorer-core's clientIpFromHeaders applies to every API
 * rate limit (it uses node:net, so this file cannot import it). The connecting peer is
 * the LAST X-Forwarded-For hop, which Render's load balancer appends. cf-connecting-ip
 * is believed only when that peer is a Cloudflare edge; otherwise the peer is the
 * client. A request that skipped Cloudflare could otherwise set cf-connecting-ip,
 * x-real-ip or a leading X-Forwarded-For entry to any unlisted address and walk past
 * the denylist.
 */
function getClientIp(request: NextRequest): string | null {
  const peer = request.headers.get('x-forwarded-for')?.split(',').pop()?.trim() || null
  const cf = request.headers.get('cf-connecting-ip')?.trim()
  return cf && peer && isCloudflarePeer(peer) ? cf : peer
}

function isBlockedIp(ip: string | null): boolean {
  if (!ip) return false
  if (ip.includes(':')) {
    const n6 = ipv6ToBigInt(ip)
    if (n6 === null) return false
    for (const { network, mask } of BLOCKED_IPV6_CIDRS) {
      if ((n6 & mask) === network) return true
    }
    return false
  }
  const n = ipToInt(ip)
  if (n === 0) return false
  for (const { network, mask } of BLOCKED_IPV4_CIDRS) {
    if ((n & mask) === network) return true
  }
  return false
}

/** One client: an IPv4 address, or an IPv6 /64 (a subscriber can rotate through a whole one for free). */
function clientKey(ip: string): string {
  const n6 = ip.includes(':') ? ipv6ToBigInt(ip) : null
  return n6 === null ? ip : `${(n6 >> 64n).toString(16)}::/64`
}

function isHeavyPath(pathname: string): boolean {
  for (const prefix of HEAVY_PATH_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix)) return true
  }
  return false
}

// Link response headers (RFC 8288) for agent discovery on the homepage.
// Advertises the API catalog, OpenAPI spec, human API docs, and sitemap so agents
// can discover capabilities without guessing well-known paths.
const HOMEPAGE_LINK_HEADER = [
  '</.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"',
  '</openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json;version=3.1"',
  '</api-docs>; rel="service-doc"; type="text/html"',
  '</sitemap.xml>; rel="sitemap"; type="application/xml"',
  '</.well-known/agent-skills/index.json>; rel="https://agentskills.io/rel/index"; type="application/json"',
].join(', ')

// Pages that have a markdown representation at /md<path>. Keep in sync with
// STATIC_HANDLERS + dispatch() in app/md/[[...slug]]/route.ts.
const MARKDOWN_PATHS = new Set<string>(['/', '/about', '/developer', '/api-docs'])

// Dynamic patterns that also have markdown representations. PK lookups in the
// route handler — sub-millisecond and cached for a year by Cache-Control.
// /address/* is intentionally excluded; its fan-out queries are too heavy.
const MARKDOWN_DYNAMIC = [
  /^\/tx\/0x[0-9a-fA-F]{64}$/,
  // Canonical block route is plural /blocks/{n}; keep the singular /block/{n}
  // working for backward-compat (older agent links) via the optional `s`.
  /^\/blocks?\/\d{1,12}$/,
]

function hasMarkdownRepresentation(pathname: string): boolean {
  if (MARKDOWN_PATHS.has(pathname)) return true
  for (const re of MARKDOWN_DYNAMIC) {
    if (re.test(pathname)) return true
  }
  return false
}

/**
 * Parse an Accept header and return true if `text/markdown` is preferred over
 * `text/html` (or HTML is absent). We treat a bare `Accept: text/markdown`
 * as preferring markdown; `Accept: text/html, text/markdown;q=0.9` as HTML.
 * This keeps browsers on HTML and lets agents opt in explicitly.
 */
function prefersMarkdown(accept: string | null): boolean {
  if (!accept) return false
  let mdQ = -1
  let htmlQ = -1
  for (const raw of accept.split(',')) {
    const part = raw.trim()
    if (!part) continue
    const [type, ...paramsRaw] = part.split(';').map((s) => s.trim())
    let q = 1
    for (const p of paramsRaw) {
      if (p.startsWith('q=')) {
        const v = parseFloat(p.slice(2))
        if (!Number.isNaN(v)) q = v
      }
    }
    if (type === 'text/markdown') mdQ = Math.max(mdQ, q)
    else if (type === 'text/html') htmlQ = Math.max(htmlQ, q)
  }
  if (mdQ < 0) return false
  return mdQ > htmlQ
}

export function middleware(request: NextRequest) {
  const ua = request.headers.get('user-agent')
  const pathname = request.nextUrl.pathname

  const clientIp = getClientIp(request)
  if (isBlockedIp(clientIp)) {
    // Structured one-line warn so post-incident greps and log shippers can
    // reconstruct block volume without parsing the access log.
    console.warn(
      `[block] ip=${clientIp ?? 'unknown'} ua=${JSON.stringify(ua ?? '')} path=${pathname}`,
    )
    return new NextResponse(null, {
      status: 403,
      headers: {
        'Cache-Control': 'no-store',
        'X-Blocked-Reason': 'abuse-source',
      },
    })
  }

  if (isTrainingBot(ua) && isHeavyPath(pathname)) {
    return new NextResponse('Too Many Requests — this path is rate-limited for crawlers. See /robots.txt.', {
      status: 429,
      headers: {
        'Retry-After': '3600',
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Throttle-Reason': 'aggressive-crawler',
      },
    })
  }

  if (clientIp && isPageLimited(pathname, ua)) {
    const { retryAfterSeconds, started } = takePage(clientKey(clientIp))
    if (started) console.warn(`[page-limit] client=${clientKey(clientIp)} ua=${JSON.stringify(ua ?? '')} path=${pathname}`)
    if (retryAfterSeconds > 0) {
      return new NextResponse(`Too many pages opened too quickly. Please try again in ${Math.ceil(retryAfterSeconds / 60)} minutes. For automated access, use the API: /api-docs`, {
        status: 429,
        headers: {
          'Retry-After': String(retryAfterSeconds),
          'Cache-Control': 'no-store',
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Throttle-Reason': 'page-limit',
        },
      })
    }
  }

  // Public API CORS. Must run before the markdown rewrite, which returns early.
  if (pathname.startsWith('/api/v1/')) {
    const headers = corsHeaders(request.headers.get('origin'), allowedOrigins())

    // Answer preflight here. Most v1 route handlers export no OPTIONS, so
    // without this a preflight gets a 405 and the real request never fires.
    if (request.method === 'OPTIONS') {
      return new NextResponse(null, { status: 204, headers })
    }

    const res = NextResponse.next()
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v)
    return res
  }

  // Markdown content negotiation — rewrite (not redirect) so the URL stays
  // canonical. Vary: Accept alone cannot keep the two answers apart (Cloudflare's
  // cache ignores it), so the rewrite goes to /md/_negotiated/…, which the /md
  // route answers with Cache-Control: private, no-store. Setting that header
  // here does nothing: Next replaces it with the route's own.
  if (
    !pathname.startsWith('/md') &&
    hasMarkdownRepresentation(pathname) &&
    prefersMarkdown(request.headers.get('accept'))
  ) {
    const url = request.nextUrl.clone()
    url.pathname = pathname === '/' ? '/md/_negotiated' : `/md/_negotiated${pathname}`
    const rewritten = NextResponse.rewrite(url)
    rewritten.headers.set('Vary', 'Accept')
    return rewritten
  }

  const response = NextResponse.next()
  if (pathname === '/') {
    response.headers.set('Link', HOMEPAGE_LINK_HEADER)
    response.headers.append('Vary', 'Accept')
  }
  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)'],
}
