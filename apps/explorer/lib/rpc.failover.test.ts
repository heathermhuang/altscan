import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getWebProvider } from './rpc'
import { getSetting } from './settings'

// rpc.test.ts mocks ethers to test the singleton and keying. These tests run
// the shipped getWebProvider() against local JSON-RPC endpoints with REAL ethers,
// because failover is ethers behaviour: #140's quorum-1 FallbackProvider passed a
// mocked constructor test while throwing the first endpoint's error without ever
// asking the next one.
vi.mock('./settings', () => ({ getSetting: vi.fn(async () => null) }))

type Mode = 'ok' | 'http408' | 'http429' | 'rpcError' | 'hang' | 'redirect'
type Endpoint = { url: string; requests: string[] }

const servers: http.Server[] = []

/**
 * A local JSON-RPC endpoint. Chain-id and block-number probes are always
 * answered, like a node that is up but failing some requests; every other method
 * gets `result`, or misbehaves per `mode`. Records each request's method
 * ('BATCH' for a JSON-RPC array). 'redirect' answers them with a 302 to `location`.
 */
async function endpoint(mode: Mode, result = '0x1', location = ''): Promise<Endpoint> {
  const requests: string[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const msg = JSON.parse(body)
      requests.push(Array.isArray(msg) ? 'BATCH' : msg.method)
      const probe = !Array.isArray(msg) && ['eth_chainId', 'eth_blockNumber'].includes(msg.method)
      if (!probe && mode === 'hang') return
      if (!probe && mode === 'redirect') {
        res.writeHead(302, { location })
        return res.end()
      }
      if (!probe && mode === 'http429') {
        // drpc's free-plan reply when rate-limited (2026-11-12)
        res.writeHead(429, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ id: 0, jsonrpc: '2.0', error: { code: 429, message: 'Too many requests' } }))
      }
      if (!probe && mode === 'http408') {
        res.writeHead(408)
        return res.end('Request Timeout')
      }
      const reply = (m: { id: number; method: string }) =>
        m.method === 'eth_chainId' ? { jsonrpc: '2.0', id: m.id, result: '0x38' }
        : m.method === 'eth_blockNumber' ? { jsonrpc: '2.0', id: m.id, result: '0x100' }
        : mode === 'rpcError' ? { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'header not found' } }
        : { jsonrpc: '2.0', id: m.id, result }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(Array.isArray(msg) ? msg.map(reply) : reply(msg)))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests }
}

/** Point the web provider at `eps`, in priority order, via the console override. */
function useEndpoints(...eps: Endpoint[]) {
  vi.mocked(getSetting).mockResolvedValue(
    { webRpcUrl: eps.map((e) => e.url).join(','), rpcTimeoutMs: 1000 } as never)
}

const ADDRS = ['11', '22', '33'].map((b) => '0x' + b.repeat(20))

beforeEach(() => {
  (globalThis as { __explorer_provider?: unknown }).__explorer_provider = null
})

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => {
    s.closeAllConnections()
    s.close(() => resolve())
  })))
})

describe('getWebProvider against real endpoints', () => {
  it('serves from the first endpoint without contacting the next while it is healthy', async () => {
    const a = await endpoint('ok', '0x1')
    const b = await endpoint('ok', '0x2')
    useEndpoints(a, b)
    expect(await (await getWebProvider()).getBalance(ADDRS[0])).toBe(1n)
    expect(b.requests).toEqual([])
  })

  it('fails over when the first endpoint answers HTTP 408', async () => {
    useEndpoints(await endpoint('http408'), await endpoint('ok', '0x2'))
    expect(await (await getWebProvider()).getBalance(ADDRS[0])).toBe(2n)
  })

  // ethers would otherwise follow the 302 and re-POST to the second server: a
  // way past the admin console's saved-host policy to any http(s) address.
  it('refuses to follow a redirect, and fails over past the endpoint that sent it', async () => {
    const target = await endpoint('ok', '0x9')
    const redirecting = await endpoint('redirect', '0x1', target.url)
    useEndpoints(redirecting)
    await expect((await getWebProvider()).getBalance(ADDRS[0])).rejects.toMatchObject({ code: 'SERVER_ERROR' })
    expect(redirecting.requests).toEqual(['eth_getBalance'])
    expect(target.requests).toEqual([])

    ;(globalThis as { __explorer_provider?: unknown }).__explorer_provider = null
    const fallback = await endpoint('ok', '0x2')
    useEndpoints(redirecting, fallback)
    expect(await (await getWebProvider()).getBalance(ADDRS[0])).toBe(2n)
    expect(target.requests).toEqual([])
  })

  // ethers retries a 429 up to 12 times with backoff by default. Under a scraper
  // flood that held every render ~8.5s against a rate-limited free RPC, and the
  // pile-up of in-flight renders ran the web service out of memory (2026-11-12).
  it('fails over on HTTP 429 after one request, without retrying the rate-limited endpoint', async () => {
    const a = await endpoint('http429')
    const b = await endpoint('ok', '0x2')
    useEndpoints(a, b)
    expect(await (await getWebProvider()).getBalance(ADDRS[0])).toBe(2n)
    expect(a.requests).toEqual(['eth_getBalance'])
  })

  it('fails a call fast when the only endpoint answers HTTP 429', async () => {
    const a = await endpoint('http429')
    useEndpoints(a)
    const started = Date.now()
    await expect((await getWebProvider()).getBalance(ADDRS[0])).rejects.toMatchObject({ code: 'SERVER_ERROR' })
    expect(a.requests).toEqual(['eth_getBalance'])
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('fails over when the first endpoint hangs past the timeout', async () => {
    useEndpoints(await endpoint('hang'), await endpoint('ok', '0x2'))
    expect(await (await getWebProvider()).getBalance(ADDRS[0])).toBe(2n)
  })

  // ethers reports ANY JSON-RPC error on eth_call as CALL_EXCEPTION, so a
  // rate-limit reply looks exactly like a revert. Failing over on both costs a
  // genuine revert one duplicate call.
  it('fails over on an eth_call error, which ethers reports as a revert', async () => {
    const word = '0x' + '2a'.padStart(64, '0')
    useEndpoints(await endpoint('rpcError'), await endpoint('ok', word))
    expect(await (await getWebProvider()).call({ to: ADDRS[0], data: '0x' })).toBe(word)
  })

  it("throws the first endpoint's error once every endpoint has failed", async () => {
    // The second endpoint hangs, so this also proves the timeout applies past the first.
    useEndpoints(await endpoint('http408'), await endpoint('hang'))
    await expect((await getWebProvider()).getBalance(ADDRS[0])).rejects.toMatchObject({ code: 'SERVER_ERROR' })
  })

  // drpc's free plan rejects any JSON-RPC batch over 3 with a 500 for the whole
  // batch, and this provider is a process-wide singleton shared by concurrent renders.
  it('never batches concurrent calls on any endpoint', async () => {
    const a = await endpoint('http408')
    const b = await endpoint('ok', '0x2')
    useEndpoints(a, b)
    const p = await getWebProvider()
    expect(await Promise.all(ADDRS.map((addr) => p.getBalance(addr)))).toEqual([2n, 2n, 2n])
    expect([...a.requests, ...b.requests]).not.toContain('BATCH')
  })

  it('sends one request per call, with no eth_chainId check before it', async () => {
    const a = await endpoint('ok')
    useEndpoints(a) // one url: what both web services run today
    const p = await getWebProvider()
    for (const addr of ADDRS) await p.getBalance(addr)
    expect(a.requests).toEqual(['eth_getBalance', 'eth_getBalance', 'eth_getBalance'])
  })
})

// A pre-EIP-155 BNB transaction (v=0x1c, no chain id) as bsc-mainnet.public.blastapi.io
// returns it: `chainId: ""` where every other node omits the field. ethers throws
// BAD_DATA parsing it, AFTER the endpoint answered, so nothing fails over and the tx
// and block pages for every such transaction errored (2026-12-12 to 2026-12-17).
const LEGACY_TX = {
  accessList: null, chainId: '', type: '0x0', nonce: '0x31f', gasPrice: '0x0', gas: '0x217c5',
  to: '0x6c2b66744678deb039a9281ff99f9155a40d90ac', value: '0x0', input: '0xb5133f09',
  r: '0xd2e04ae1a64ced19f4c5781e2666074d75d65d9d02a71a7e2bbf24319e0e2f6e',
  s: '0x470d0a5f7ba6fbe081ccba4031afcbfc84db7001b6f302924e84ac8acf7ec75e',
  v: '0x1c',
  hash: '0xf56303f56c7758501d69a91f3e0cd6391c9d6a88ed50fa57ac2cf9054769e983',
  blockHash: '0x5418d44a12ac73deca09829694740c7017923b3566f6011233f860005f913136',
  blockNumber: '0x82925d2', transactionIndex: '0x8',
  from: '0xbc9a73161da5c7036051ffc73f6d3148e18f9cd9',
}
const LEGACY_BLOCK = {
  baseFeePerGas: '0x0', difficulty: '0x2', extraData: '0x', gasLimit: '0x4c4b400', gasUsed: '0x11d29c8',
  hash: LEGACY_TX.blockHash, logsBloom: '0x', miner: '0x7e1fdf03eb3ac35bf0256694d7fbe6b6d7b3e0c8',
  mixHash: '0x0000000000000000000000000000000000000000000000000000000000000320',
  nonce: '0x0000000000000000', number: LEGACY_TX.blockNumber,
  parentHash: '0xc777b7167df26baffa1b4d3eecf7c10c1dff746c9fabbaf78b434467311a4ecc',
  receiptsRoot: '0x021af381e304a72fa58353d7281589691a0207e5df1fc313ba3252c9fdc94483',
  sha3Uncles: '0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347',
  stateRoot: '0x2807277d6f06d44a2194f4e1a9485d050300a96b542a025bf6634227f232f8d9',
  timestamp: '0x6b0f7bb1', transactions: [LEGACY_TX], uncles: [],
}

describe('a node that sends an empty chainId on a legacy transaction', () => {
  it('reads the transaction as having no chain id', async () => {
    useEndpoints(await endpoint('ok', LEGACY_TX as never))
    const tx = await (await getWebProvider()).getTransaction(LEGACY_TX.hash)
    expect(tx?.hash).toBe(LEGACY_TX.hash)
    expect(tx?.from.toLowerCase()).toBe(LEGACY_TX.from)
  })

  it('reads a block with full transactions, from that node and without asking the next', async () => {
    const next = await endpoint('ok', '0x1')
    useEndpoints(await endpoint('ok', LEGACY_BLOCK as never), next)
    const block = await (await getWebProvider()).getBlock(LEGACY_TX.blockNumber, true)
    expect(block?.prefetchedTransactions.map((t) => t.hash)).toEqual([LEGACY_TX.hash])
    expect(next.requests).toEqual([])
  })
})

// A contract creation as bsc-mainnet.public.blastapi.io returns it: `to: ""` where
// other nodes send null. ethers rejects "" as an address, the same way (input trimmed).
const CREATION_TX = {
  blockHash: '0xc16e748f0f73d12e69f5b2a27701f26dcfa7ebb44f974e4cb1b05b48edf50ba8', blockNumber: '0x8280ae4',
  from: '0x6f9c13818197a32431c2fef770a3195856838e29', gas: '0x5a5d3c', gasPrice: '0x2faf080',
  maxFeePerGas: '0x2faf080', maxPriorityFeePerGas: '0x2faf080',
  hash: '0xaa166e365bea283fbc0af19c38f9645630a541112037e41107897c6ae77a0bdb', input: '0x60e06040',
  nonce: '0x0', to: '', transactionIndex: '0x5', value: '0xde0b6b3a7640000', type: '0x2', accessList: [],
  chainId: '0x38', yParity: '0x1', v: '0x1',
  r: '0xb4cf4c0f6dd45ab91245ba2ffbcfc954a7c910b28f3912aade3548033ca2d629',
  s: '0x1dabcae9fa24440766f09a90c91964adde04dfaa620cece64e9fced3f7f58d9f',
}

describe('a node that sends an empty `to` on a contract creation', () => {
  it('reads the transaction with no recipient', async () => {
    useEndpoints(await endpoint('ok', CREATION_TX as never))
    const tx = await (await getWebProvider()).getTransaction(CREATION_TX.hash)
    expect(tx?.hash).toBe(CREATION_TX.hash)
    expect(tx?.to).toBeNull()
  })

  it('reads a block that contains one', async () => {
    useEndpoints(await endpoint('ok', { ...LEGACY_BLOCK, hash: CREATION_TX.blockHash, number: CREATION_TX.blockNumber, transactions: [CREATION_TX] } as never))
    const block = await (await getWebProvider()).getBlock(CREATION_TX.blockNumber, true)
    expect(block?.prefetchedTransactions.map((t) => t.to)).toEqual([null])
  })
})
