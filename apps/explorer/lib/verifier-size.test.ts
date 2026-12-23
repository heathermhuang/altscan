import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// An outsider picks which contract is looked up, and so how much Sourcify sends back. Real axios against a local
// server standing in for Sourcify: only the host is swapped, every option is the one the verifier passes.
const h = vi.hoisted(() => ({ base: '' }))
vi.mock('axios', async (orig) => {
  const real = (await orig<typeof import('axios')>()).default
  return { default: { get: (_url: string, config: object) => real.get(h.base, { ...config, proxy: false }) } }
})
import { checkSourcify } from '@/lib/verifier'

let server: Server
let bytes = 0
const body = () => JSON.stringify({ match: 'match', sources: { 'A.sol': { content: 'x'.repeat(bytes) } }, abi: [] })
beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
    res.end(gzipSync(body()))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  h.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})
afterAll(() => new Promise((r) => server.close(r)))

const ADDRESS = '0xdAC17F958D2ee523a2206206994597C13D831ec7'

describe('checkSourcify response size', () => {
  it('reads an answer of a few MB, as a many-file contract has', async () => {
    bytes = 3_000_000
    expect((await checkSourcify(ADDRESS, 1)).verified).toBe(true)
  })

  it('gives up on one past the cap, counted after decompression', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    bytes = 6_000_000 // about 6 KB on the wire
    expect(await checkSourcify(ADDRESS, 1)).toEqual({ verified: false })
  })
})
