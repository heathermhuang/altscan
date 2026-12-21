/**
 * Where a webhook may be delivered (2026-12-20 audit, finding 3). The database, DNS and both transports are faked;
 * nothing here reaches the network. Every case asserts that NEITHER transport was asked to send: the pinned POST
 * (webhook-http) or a bare fetch.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  lookup: [] as Array<{ address: string; family: number }>,
  url: 'https://hooks.example.com/x',
  posts: [] as string[],
}))

vi.mock('./db', async (orig) => {
  const db = {
    select: () => ({ from: () => ({ where: async () => [{ id: 1, url: h.url, secret: 'k', secretEnc: null, watchAddress: null, eventTypes: ['tx'] }] }) }),
    execute: async () => [{ webhook_id: 1, secret: 'k', secret_enc: null }],
    update: () => ({ set: () => ({ where: async () => [] }) }),
  }
  return { ...(await orig<typeof import('./db')>()), getDb: () => db }
})
vi.mock('node:dns/promises', () => ({ default: { lookup: async () => h.lookup } }))
vi.mock('./webhook-http', async (orig) => ({
  ...(await orig<typeof import('./webhook-http')>()),
  postPinned: async (url: string) => { h.posts.push(url); return { ok: true } },
}))

const tx = [{ hash: '0x01', fromAddress: '0x' + 'a'.repeat(40), toAddress: null, value: '1' }]
let block = 0
const fetches: string[] = []

async function deliver(url: string, address: string): Promise<string[]> {
  h.url = url
  h.lookup = [{ address, family: address.includes(':') ? 6 : 4 }]
  h.posts.length = 0
  fetches.length = 0
  vi.stubGlobal('fetch', async (u: string) => { fetches.push(String(u)); return new Response(null, { status: 200 }) })
  const { notifyWebhooks } = await import('./webhook-notifier')
  await notifyWebhooks(tx, block, new Date(), `0x${block++}`)
  return [...h.posts, ...fetches]
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('webhook delivery refuses a host that resolves to a reserved address', () => {
  it.each([
    // Refused before this change too.
    '127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', 'fe80::1', '::ffff:127.0.0.1',
    // Accepted before it: reserved, documentation, benchmarking, multicast, translation and site-local ranges.
    'fe90::1', 'febf::1', 'fec0::1', '::', '64:ff9b::7f00:1', '::ffff:7f00:1', '2002:7f00:1::', '2001::1',
    'ff02::1', '198.18.0.1', '240.0.0.1', '192.0.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1',
    '224.0.0.1', '255.255.255.255',
  ])('%s', async (address) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await deliver('https://hooks.example.com/x', address)).toEqual([])
  })
})

describe('webhook delivery port', () => {
  it.each(['6379', '22', '8443'])('refuses port %s', async (port) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await deliver(`https://hooks.example.com:${port}/x`, '93.184.216.34')).toEqual([])
  })

  it('still delivers to 443, written or implied', async () => {
    expect(await deliver('https://hooks.example.com:443/x', '93.184.216.34')).toHaveLength(1)
    expect(await deliver('https://hooks.example.com/x', '93.184.216.34')).toHaveLength(1)
  })
})
