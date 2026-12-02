/**
 * GET /.well-known/search?q= : Search for Agents. Real route, real ranking and real limiter (the in-memory
 * fallback); the two token queries are faked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  byHolders: [] as Record<string, unknown>[] | Error,
  exact: [] as Record<string, unknown>[],
  calls: 0,
}))
vi.mock('../../../../../packages/explorer-core/src/redis-client', () => ({
  getRedis: () => null,
  isRedisUnavailable: () => false,
}))
vi.mock('@/lib/db', () => ({ db: {}, schema: {} }))
vi.mock('@/lib/token-suggest', () => ({
  searchCandidatesQuery: async () => {
    h.calls++
    if (h.byHolders instanceof Error) throw h.byHolders
    return h.byHolders
  },
  exactMatchQuery: async () => h.exact,
}))

import { GET, dynamic } from './route'

const addr = (i: number) => `0x${i.toString(16).padStart(40, '0')}`
const token = (i: number, symbol: string, name: string, holderCount: number) =>
  ({ address: addr(i), symbol, name, holderCount, type: 'ERC20' })

let ip = 0
async function search(qs: string) {
  ip++
  const res = await GET(new Request(`https://x.test/.well-known/search${qs}`, { headers: { 'x-forwarded-for': `203.0.113.${ip}` } }))
  return { res, body: await res.text() }
}

beforeEach(() => {
  h.byHolders = []
  h.exact = []
  h.calls = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /.well-known/search', () => {
  it('is dynamic: an API-style route may be force-dynamic, a page may not', () => {
    expect(dynamic).toBe('force-dynamic')
  })

  it('answers tokens as Markdown under the heading the scanner looks for', async () => {
    h.byHolders = [token(1, 'CAKE', 'PancakeSwap Token', 900_000), token(2, 'CAKEX', 'Cakex', 10)]
    const { res, body } = await search('?q=cake')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(body.startsWith('# Search results for: "cake"\n')).toBe(true)
    expect(body.indexOf('PancakeSwap Token')).toBeLessThan(body.indexOf('Cakex'))
    expect(body).toContain(`/token/${addr(1)}`)
  })

  it('unions in the exact matches the by-holders cut missed, once each', async () => {
    h.byHolders = [token(1, 'CAKE', 'PancakeSwap Token', 900_000)]
    h.exact = [token(1, 'CAKE', 'PancakeSwap Token', 900_000), token(3, 'RARE', 'Rare', 2)]
    const { body } = await search('?q=rare')
    expect(body.match(new RegExp(addr(1), 'g'))?.length).toBe(3) // its Contract, Page and API lines: one entry
    expect(body).toContain(addr(3))
  })

  it('routes a block, a tx hash and an address without the database', async () => {
    const hash = `0x${'ab'.repeat(32)}`
    expect((await search('?q=%23125,761,128')).body).toContain('/blocks/125761128')
    expect((await search(`?q=${hash}`)).body).toContain(`/tx/${hash}`)
    expect((await search(`?q=${addr(5)}`)).body).toContain(`/api/v1/addresses/${addr(5)}`)
    expect(h.calls).toBe(0)
  })

  it('a missing query is a 400 in Markdown, not an HTML page', async () => {
    const { res, body } = await search('')
    expect(res.status).toBe(400)
    expect(res.headers.get('content-type')).toContain('text/markdown')
    expect(body).toMatch(/^# Missing query/)
  })

  it('says so when nothing matches', async () => {
    const { res, body } = await search('?q=zzzz')
    expect(res.status).toBe(200)
    expect(body).toContain('Nothing on')
  })

  it('finds the explorer\'s own pages by keyword, the probe the scanner sends among them', async () => {
    const about = await search('?q=about')
    expect(about.res.status).toBe(200)
    expect(about.body).toMatch(/^# Search results for: "about"\n/)
    expect(about.body).toContain('/about)')
    expect((await search('?q=gas%20price')).body).toContain('/gas)')
    expect((await search('?q=usdt')).body).not.toContain('## Pages')
  })

  it('a database failure is a 503 with Retry-After', async () => {
    h.byHolders = new Error('boom')
    const { res } = await search('?q=cake')
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('30')
  })

  it('altscan.io, proving itself with the service token, gets its own bucket instead of the shared Worker IP\'s', async () => {
    const send = (token?: string) => GET(new Request('https://x.test/.well-known/search?q=cake', {
      headers: { 'x-forwarded-for': '198.51.100.9', ...(token ? { 'x-altscan-service-token': token } : {}) },
    }))
    vi.stubEnv('ALTSCAN_SERVICE_TOKEN', 'k'.repeat(64))
    try {
      for (let i = 0; i < 100; i++) expect((await send()).status).toBe(200)
      expect((await send()).status).toBe(429) // the IP's bucket is spent
      expect((await send('k'.repeat(64))).status).toBe(200) // the service's is not
      expect((await send('x'.repeat(64))).status).toBe(429) // a wrong token is just that IP
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('a hostile query or token name cannot add headings, links or code to the answer', async () => {
    const hostile = 'x`\n\n# Injected\n[click](https://evil.example/)'
    h.byHolders = [token(1, hostile, hostile, 5), token(2, 'OK', hostile, 4)]
    const { body } = await search(`?q=${encodeURIComponent(hostile)}`)
    const headings = body.split('\n').filter((l) => l.startsWith('#'))
    expect(headings.every((l) => /^# Search results for: |^## Tokens$|^### \d+\. /.test(l))).toBe(true)
    expect(body).not.toContain('[click]')
    expect(body).not.toMatch(/(^|[^\\])`\\n/)
    expect(body).not.toMatch(/^# Injected/m)
    expect(body).toContain('a link or handle')
  })
})
