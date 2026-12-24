import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isPageLimited, PAGE_LIMIT, PAGE_LIMIT_MAX_CLIENTS, PAGE_PENALTY_MS, takePage } from './page-limit'

const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
const TX = '/tx/0x' + 'ab'.repeat(32)
const T0 = 1_000_000

function at(client: string, now: number) {
  vi.setSystemTime(now)
  return takePage(client)
}
function spend(client: string, n: number, now: number) {
  let last = at(client, now)
  for (let i = 1; i < n; i++) last = takePage(client)
  return last
}

describe('isPageLimited', () => {
  it('covers transaction and address pages for browsers and unnamed clients', () => {
    expect(isPageLimited(TX, CHROME)).toBe(true)
    expect(isPageLimited('/address/0x1', CHROME)).toBe(true)
    expect(isPageLimited(TX, null)).toBe(true)
  })

  it('leaves out block pages (the live tape prefetches them), lists and the API', () => {
    for (const path of ['/', '/blocks/1', '/blocks', '/txs', '/token/0x1', '/api/v1/transactions', '/api/address/0x1/live']) {
      expect(isPageLimited(path, CHROME), path).toBe(false)
    }
  })

  it.each(['Googlebot/2.1', 'bingbot/2.0', 'Claude-SearchBot/1.0', 'OAI-SearchBot/1.0'])('exempts %s', (bot) => {
    expect(isPageLimited(TX, `Mozilla/5.0 (compatible; ${bot})`)).toBe(false)
  })
})

describe('takePage', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('serves up to the limit, then refuses for the penalty and reports its start once', () => {
    expect(spend('a', PAGE_LIMIT, T0)).toEqual({ retryAfterSeconds: 0, started: false })
    expect(at('a', T0 + 1000)).toEqual({ retryAfterSeconds: PAGE_PENALTY_MS / 1000, started: true })
    expect(at('a', T0 + 61_000)).toEqual({ retryAfterSeconds: PAGE_PENALTY_MS / 1000 - 60, started: false })
    expect(at('a', T0 + 1000 + PAGE_PENALTY_MS).retryAfterSeconds).toBe(0)
  })

  it('starts a new window after a minute, and counts each client apart', () => {
    spend('b', PAGE_LIMIT, T0)
    expect(at('c', T0).retryAfterSeconds).toBe(0)
    expect(spend('b', PAGE_LIMIT, T0 + 60_000).retryAfterSeconds).toBe(0)
  })

  it('bounds memory: past the cap the oldest client is dropped', () => {
    spend('oldest', PAGE_LIMIT + 1, T0)
    for (let i = 0; i < PAGE_LIMIT_MAX_CLIENTS; i++) at(`n${i}`, T0)
    expect(at('oldest', T0).retryAfterSeconds).toBe(0)
    expect(spend(`n${PAGE_LIMIT_MAX_CLIENTS - 1}`, PAGE_LIMIT, T0).started).toBe(true)
  })
})

// A prefetching link would spend a visitor's allowance on pages they never opened: a transaction
// list shows more rows than PAGE_LIMIT.
describe('links to limited pages', () => {
  const ROOT = join(__dirname, '..')
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name)
      if (name === 'node_modules' || name.startsWith('.')) return []
      if (statSync(p).isDirectory()) return sources(p)
      return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [p] : []
    })
  }

  it('never prefetch', () => {
    const links = sources(ROOT).flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/<Link\s[^>]*?href=(?:"|\{`)\/(?:tx|address)\/[^>]*>/g)]
        .map(([tag]) => ({ file: file.slice(ROOT.length + 1), tag })))
    expect(links.length).toBeGreaterThanOrEqual(10)
    expect(links.filter(({ tag }) => !tag.includes('prefetch={false}'))).toEqual([])
  })
})
