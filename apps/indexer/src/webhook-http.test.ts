/**
 * The pinned POST connects only to an address its own lookup checked (2026-12-20 audit, finding 3). These cases open
 * a real listener on 127.0.0.1 and nothing else: every lookup is faked, so no request leaves this machine.
 */
import net from 'node:net'
import nodeDns from 'node:dns'
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ lookup: [] as Array<{ address: string; family: number }> }))
vi.mock('node:dns/promises', () => ({ default: { lookup: async () => h.lookup } }))

import { isPublicAddress, postPinned, publicOnlyLookup } from './webhook-http'

afterEach(() => { vi.restoreAllMocks() })

describe('isPublicAddress', () => {
  it.each(['93.184.216.34', '8.8.8.8', '100.128.0.1', '2606:4700::1111', '2001:4860:4860::8888'])('%s is public', (a) => {
    expect(isPublicAddress(a)).toBe(true)
  })
  it.each(['0.0.0.0', '100.64.0.1', '172.31.255.255', '192.88.99.1', '::FFFF:7F00:1', 'fd00::1', 'not-an-ip'])('%s is not', (a) => {
    expect(isPublicAddress(a)).toBe(false)
  })
})

describe('publicOnlyLookup', () => {
  const run = (all: boolean) => new Promise<{ err: NodeJS.ErrnoException | null; res: unknown }>((resolve) =>
    publicOnlyLookup('hooks.example.com', { all }, (err, res, family) => resolve({ err, res: all ? res : [res, family] })))

  it('answers in both shapes the socket may ask for', async () => {
    h.lookup = [{ address: '93.184.216.34', family: 4 }]
    expect(await run(true)).toEqual({ err: null, res: [{ address: '93.184.216.34', family: 4 }] })
    expect(await run(false)).toEqual({ err: null, res: ['93.184.216.34', 4] })
  })

  it('refuses the whole answer when any address is not public', async () => {
    h.lookup = [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]
    const { err } = await run(true)
    expect(err?.code).toBe('EWEBHOOKADDR')
  })
})

describe('postPinned', () => {
  it('never connects to an address its own lookup refused, whatever the system resolver says', async () => {
    let hits = 0
    const srv = net.createServer((s) => { hits++; s.destroy() })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const port = (srv.address() as net.AddressInfo).port
    // The checked lookup answers loopback, and so does the system resolver. A request that resolved the host any
    // other way than through publicOnlyLookup would reach the listener.
    h.lookup = [{ address: '127.0.0.1', family: 4 }]
    vi.spyOn(nodeDns, 'lookup').mockImplementation(((_h: string, opts: any, cb: any) => {
      const done = typeof opts === 'function' ? opts : cb
      return opts?.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)
    }) as any)
    try {
      const err = await postPinned(`https://rebind.example.com:${port}/x`, { method: 'POST', headers: {}, body: '{}', signal: AbortSignal.timeout(2000) })
        .then(() => null, (e: NodeJS.ErrnoException) => e)
      expect(err?.code).toBe('EWEBHOOKADDR')
      await new Promise((r) => setTimeout(r, 100))
      expect(hits).toBe(0)
    } finally {
      srv.close()
    }
  })
})
