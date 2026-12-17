import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { installLoadShed } from './load-shed'

const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r) })))
})

/** Starts a server whose handler holds every response until release() is called. */
async function start(max: number) {
  // A fresh subclass per test, so patching its prototype leaves http.Server and other tests alone.
  class TestServer extends http.Server {}
  const shed = installLoadShed(TestServer.prototype, max)
  const held: http.ServerResponse[] = []
  const server = new TestServer((_req, res) => { held.push(res) })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const get = (path: string) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
        res.resume()
        resolve({ status: res.statusCode ?? 0, headers: res.headers })
      })
      req.on('error', reject)
    })
  const until = async (cond: () => boolean) => { while (!cond()) await new Promise((r) => setTimeout(r, 5)) }
  const release = () => held.splice(0).forEach((res) => res.end('ok'))
  return { shed, held, get, until, release }
}

describe('installLoadShed', () => {
  it('refuses requests past the cap with an uncacheable 503 and admits them again once one finishes', async () => {
    const { shed, held, get, until, release } = await start(2)
    const admitted = [get('/tx/0x1'), get('/address/0x2')]
    await until(() => held.length === 2)

    const refused = await get('/tx/0x3')
    expect(refused.status).toBe(503)
    expect(refused.headers['retry-after']).toBe('5')
    expect(refused.headers['cache-control']).toBe('no-store')
    expect(shed.inFlight()).toBe(2)

    release()
    expect((await Promise.all(admitted)).map((r) => r.status)).toEqual([200, 200])
    await until(() => shed.inFlight() === 0)
    const again = get('/blocks')
    await until(() => held.length === 1)
    release()
    expect((await again).status).toBe(200)
    expect(shed.takeRefused()).toBe(1)
    expect(shed.takeRefused()).toBe(0)
  })

  it('never refuses the health check or static assets, and does not count them', async () => {
    const { shed, held, get, until, release } = await start(1)
    const page = get('/tx/0x1')
    await until(() => held.length === 1)

    const exempt = [get('/api/ping'), get('/api/health?x=1'), get('/_next/static/chunks/a.js')]
    await until(() => held.length === 4)
    expect(shed.inFlight()).toBe(1)
    release()
    expect((await Promise.all([page, ...exempt])).map((r) => r.status)).toEqual([200, 200, 200, 200])
    expect(shed.takeRefused()).toBe(0)
  })

  it('frees the slot when the client disconnects before the response', async () => {
    const { shed, held, until } = await start(1)
    const { port } = servers[0].address() as AddressInfo
    const req = http.get({ host: '127.0.0.1', port, path: '/tx/0x1', agent: false })
    req.on('error', () => {})
    await until(() => held.length === 1)
    expect(shed.inFlight()).toBe(1)
    req.destroy()
    await until(() => shed.inFlight() === 0)
  })
})
