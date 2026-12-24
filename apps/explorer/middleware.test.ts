import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { middleware } from './middleware'
import { PAGE_LIMIT, PAGE_PENALTY_MS } from './lib/page-limit'
import { CLOUDFLARE_RANGES } from '@altscan/explorer-core/cloudflare-ranges'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'

// As in prod: Render's load balancer appends the Cloudflare edge it received the request from
// as the LAST X-Forwarded-For hop, and cf-connecting-ip carries the visitor.
const CF_EDGE = '162.158.193.138'
function statusFor(ip: string, path = '/tx/0x' + 'ab'.repeat(32)): number {
  return statusWith({ 'cf-connecting-ip': ip, 'x-forwarded-for': `${ip}, ${CF_EDGE}` }, path)
}
function statusWith(headers: Record<string, string>, path = '/tx/0x' + 'ab'.repeat(32)): number {
  const req = new NextRequest(`https://ethscan.io${path}`, { headers: { 'user-agent': UA, ...headers } })
  return middleware(req).status
}

describe('markdown negotiation', () => {
  // A markdown answer at a page URL goes to /md/_negotiated/…, where the /md route marks it private. The
  // middleware cannot do that itself: Next replaces a middleware Cache-Control with the route's own.
  const TX = '/tx/0x' + 'ab'.repeat(32)
  const at = (path: string, accept: string) =>
    middleware(new NextRequest(`https://ethscan.io${path}`, { headers: { accept, 'user-agent': UA } }))
  const target = (res: Response) => {
    const to = res.headers.get('x-middleware-rewrite')
    return to === null ? null : new URL(to).pathname
  }

  it.each([
    [TX, `/md/_negotiated${TX}`],
    ['/blocks/1', '/md/_negotiated/blocks/1'],
    ['/block/1', '/md/_negotiated/block/1'],
    ['/about', '/md/_negotiated/about'],
    ['/', '/md/_negotiated'],
  ])('rewrites a markdown request for %s to %s', (path, to) => {
    expect(target(at(path, 'text/markdown'))).toBe(to)
  })

  it('leaves browsers on the page and direct /md URLs on the public route', () => {
    expect(target(at(TX, 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'))).toBeNull()
    expect(target(at('/md' + TX, 'text/markdown'))).toBeNull()
  })
})

describe('middleware IP denylist', () => {
  it('blocks the IPv4 abuse range', () => {
    expect(statusFor('47.79.13.1')).toBe(403)
    expect(statusFor('47.80.0.1')).not.toBe(403)
  })

  // Real client IPs from the 2026-10-19 ethscan-web /tx/ flood, one per blocked /29.
  it.each([
    '2a12:f547:9b10:3cf1:8d2e:41a7:5c09:e3b2',
    '2a13:f40:1a2b:3c4d:5e6f:7a8b:9c0d:1e2f',
    '2a10:7b07:1708:4ff7:6c10:1d85:4351:af34',
    '2a10:4a06:77:0:1:2:3:4',
    '2a13:dcc5::1',
    '2a01:F2C3::abcd',
    '2a11:c47:ffff:ffff:ffff:ffff:ffff:ffff',
    '2a12:da80::',
  ])('blocks %s', (ip) => {
    expect(statusFor(ip)).toBe(403)
  })

  it.each([
    '2a12:f548::1', // first address past 2a12:f540::/29
    '2a13:f3f:ffff::1', // last /32 before 2a13:f40::/29
    '2804:14c:5b80:8a3e::1', // residential tail of the same flood — not denylisted
    '2606:4700::1111',
    '::1',
    'not-an-ip',
    '2a12:f547::1::2', // two "::" — invalid, never blocked
  ])('does not block %s', (ip) => {
    expect(statusFor(ip)).not.toBe(403)
  })
})

// The denylist reads the visitor's IP by explorer-core's clientIpFromHeaders rule: the
// connecting peer is the last X-Forwarded-For hop, and cf-connecting-ip counts only when
// that peer is a Cloudflare edge. A request that reached Render without crossing
// Cloudflare could otherwise name any address it liked and walk past the block.
describe('middleware client IP: cf-connecting-ip only from a Cloudflare peer', () => {
  const BLOCKED = '47.79.13.1'

  it('a blocked client that skipped Cloudflare cannot forge its way past', () => {
    expect(statusWith({ 'x-forwarded-for': BLOCKED, 'cf-connecting-ip': '8.8.8.8' })).toBe(403)
    expect(statusWith({ 'x-forwarded-for': BLOCKED, 'x-real-ip': '8.8.8.8' })).toBe(403)
    expect(statusWith({ 'x-forwarded-for': `8.8.8.8, ${BLOCKED}` })).toBe(403)
  })

  it('a cf-connecting-ip from a peer that is not Cloudflare is not believed', () => {
    expect(statusWith({ 'x-forwarded-for': '198.51.100.7', 'cf-connecting-ip': BLOCKED })).not.toBe(403)
    // Just outside 172.64.0.0/13, and with no peer at all.
    expect(statusWith({ 'x-forwarded-for': '172.72.0.1', 'cf-connecting-ip': BLOCKED })).not.toBe(403)
    expect(statusWith({ 'cf-connecting-ip': BLOCKED })).not.toBe(403)
  })

  it.each(CLOUDFLARE_RANGES)('believes cf-connecting-ip behind an edge in %s', (range) => {
    const net = range.split('/')[0]
    const edge = net.includes(':') ? `${net}1` : net.replace(/\.0$/, '.1')
    expect(statusWith({ 'x-forwarded-for': `${BLOCKED}, ${edge}`, 'cf-connecting-ip': BLOCKED })).toBe(403)
  })
})

describe('middleware page limit', () => {
  const open = (ip: string, n: number, path?: string) => {
    let status = 0
    for (let i = 0; i < n; i++) status = statusFor(ip, path)
    return status
  }

  it('answers 429 with Retry-After once one client passes the limit, and leaves others alone', () => {
    expect(open('198.51.100.20', PAGE_LIMIT)).toBe(200)
    const res = middleware(new NextRequest('https://bnbscan.com/address/0x1', {
      headers: { 'user-agent': UA, 'cf-connecting-ip': '198.51.100.20', 'x-forwarded-for': `198.51.100.20, ${CF_EDGE}` },
    }))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe(String(PAGE_PENALTY_MS / 1000))
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(statusFor('198.51.100.21')).toBe(200)
    // Everything but the limited pages still answers.
    expect(statusFor('198.51.100.20', '/')).toBe(200)
  })

  it('counts an IPv6 /64 as one client', () => {
    expect(open('2001:db8:1:2::1', PAGE_LIMIT)).toBe(200)
    expect(statusFor('2001:db8:1:2:ffff::9')).toBe(429)
    expect(statusFor('2001:db8:1:3::1')).toBe(200)
  })

  it('does not count block pages', () => {
    expect(open('198.51.100.22', PAGE_LIMIT + 5, '/blocks/1')).toBe(200)
  })
})
