/**
 * The caller's `args` must never reach ethers as anything but the ABI inputs. ethers 6 takes one
 * element more than the inputs as an overrides object (contract.js:203-204), so a trailing
 * `{enableCcipRead:true}` made the web server fetch whatever gateway URL the contract named
 * (EIP-3668 OffchainLookup), and `{blockTag, gasLimit}` changed the eth_call. A name that is also a
 * BaseContract member (queryFilter, ...) resolved to that member instead of the ABI function.
 * Real ethers Contract and the shipped getWebProvider against 127.0.0.1 stubs; DB, auth and settings
 * are mocked. No real RPC, no database.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Interface } from 'ethers'

const h = vi.hoisted(() => ({ abi: '' }))
vi.mock('@/lib/db', () => ({
  schema: { contracts: { address: 'address' } },
  db: { select: () => ({ from: () => ({ where: async () => [{ abi: h.abi }] }) }) },
}))
vi.mock('@/lib/api-auth', () => ({ authRequest: async () => ({ ok: true, limited: false }), authFailure: () => null }))
vi.mock('@/lib/settings', () => ({ getSetting: vi.fn(async () => null) }))

import { POST } from './route'
import { getSetting } from '@/lib/settings'

const ADDR = '0x' + '42'.repeat(20)
const IFACE = new Interface([
  'error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)',
  'function resolve(bytes32 node) view returns (bytes)',
  'function cb(bytes response, bytes extra) view returns (bytes)',
  'function plain() view returns (uint256)',
  'function queryFilter(string a, uint256 b, string c) view returns (uint256)',
])

type Rpc = { methods: string[]; calls: unknown[][] }
const servers: http.Server[] = []
async function listen(handler: http.RequestListener): Promise<string> {
  const s = http.createServer(handler)
  servers.push(s)
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}
const send = (res: http.ServerResponse, v: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }

/** A node: `resolve` reverts with OffchainLookup pointing at `gateway`; `cb` echoes; `plain` returns 7. */
async function node(gateway: string): Promise<Rpc & { url: string }> {
  const rec: Rpc = { methods: [], calls: [] }
  const url = await listen((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const m = JSON.parse(body)
      rec.methods.push(m.method)
      const ok = (result: unknown) => send(res, { jsonrpc: '2.0', id: m.id, result })
      if (m.method === 'eth_chainId') return ok('0x38')
      if (m.method === 'eth_blockNumber') return ok('0x100')
      if (m.method === 'eth_getLogs') return ok([])
      if (m.method !== 'eth_call') return ok('0x')
      rec.calls.push(m.params)
      const data: string = m.params[0].data ?? m.params[0].input
      const sel = data.slice(0, 10)
      if (sel === IFACE.getFunction('resolve')!.selector) {
        const revert = IFACE.encodeErrorResult('OffchainLookup', [ADDR, [`${gateway}/{sender}/{data}.json`], '0xabcd', IFACE.getFunction('cb')!.selector, '0x'])
        return send(res, { jsonrpc: '2.0', id: m.id, error: { code: 3, message: 'execution reverted', data: revert } })
      }
      if (sel === IFACE.getFunction('cb')!.selector) {
        const [response] = IFACE.decodeFunctionData('cb', data)
        return ok(IFACE.encodeFunctionResult('cb', [response]))
      }
      return ok(IFACE.encodeFunctionResult('plain', [7]))
    })
  })
  return { url, ...rec }
}

async function call(body: unknown) {
  const req = new Request(`https://x.test/api/v1/contracts/${ADDR}/call`, { method: 'POST', body: JSON.stringify(body) })
  const res = await POST(req, { params: Promise.resolve({ address: ADDR }) })
  return { status: res.status, json: await res.json() }
}

let gatewayHits: string[]
let rpc: Rpc & { url: string }
beforeEach(async () => {
  (globalThis as { __explorer_provider?: unknown }).__explorer_provider = null
  h.abi = IFACE.formatJson()
  gatewayHits = []
  // Stands in for an internal-only host the web service can reach (Render private network, metadata, ...).
  const gateway = await listen((req, res) => { gatewayHits.push(`${req.method} ${req.url}`); send(res, { data: '0x' + 'beef'.repeat(4) }) })
  rpc = await node(gateway)
  vi.mocked(getSetting).mockResolvedValue({ webRpcUrl: rpc.url, rpcTimeoutMs: 2000 } as never)
})
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()) })))
})

describe('POST /api/v1/contracts/:address/call args', () => {
  it('a trailing {enableCcipRead:true} does not make the web server fetch a URL the contract names (SSRF)', async () => {
    const r = await call({ functionName: 'resolve', args: ['0x' + '00'.repeat(32), { enableCcipRead: true }] })
    expect(gatewayHits, `status ${r.status} body ${JSON.stringify(r.json)}`).toEqual([])
  })

  it('refuses a trailing overrides object instead of changing the block or gas of the eth_call', async () => {
    const r = await call({ functionName: 'plain', args: [{ blockTag: '0x1', gasLimit: '0xffffffffffff' }] })
    expect(r.status, JSON.stringify(r.json)).toBe(400)
    expect(rpc.calls).toEqual([])
  })

  it('still answers a call with exactly the ABI inputs', async () => {
    const r = await call({ functionName: 'plain', args: [] })
    expect(r).toEqual({ status: 200, json: { result: '7' } })
  })

  it('an ABI function named like a Contract member runs the ABI function, not the ethers member', async () => {
    await call({ functionName: 'queryFilter', args: ['*', 0, 'latest'] })
    expect(rpc.methods).not.toContain('eth_getLogs')
    expect(rpc.methods).toContain('eth_call')
  })
})
