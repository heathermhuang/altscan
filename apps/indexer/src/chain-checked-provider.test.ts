import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { Network } from 'ethers'
import { ChainCheckedProvider, WrongChainError } from './chain-checked-provider'

/** A 127.0.0.1 node stub. `chainId` is what it answers to eth_chainId; `fail` 500s the next n requests. */
const node = { chainId: '0x38', fail: 0, methods: [] as string[] }
let server: http.Server
let url: string

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      if (node.fail > 0) { node.fail--; res.writeHead(500); res.end('down'); return }
      const parsed = JSON.parse(body)
      const out = [].concat(parsed).map((m: { id: number; method: string }) => {
        node.methods.push(m.method)
        return { jsonrpc: '2.0', id: m.id, result: m.method === 'eth_chainId' ? node.chainId : '0x1234' }
      })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(Array.isArray(parsed) ? out : out[0]))
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => { await new Promise(r => server.close(r)) })
beforeEach(() => { node.chainId = '0x38'; node.fail = 0; node.methods = [] })

const bnb = Network.from(56)
const make = () => new ChainCheckedProvider(url, bnb, { staticNetwork: bnb })

describe('ChainCheckedProvider', () => {
  it('refuses every request from an endpoint on another chain, and sends it nothing else', async () => {
    node.chainId = '0x1'
    const p = make()
    await expect(p.getBlockNumber()).rejects.toBeInstanceOf(WrongChainError)
    await expect(p.getBlockNumber()).rejects.toBeInstanceOf(WrongChainError)
    expect(node.methods).toEqual(['eth_chainId'])
  })

  it('serves an endpoint on the configured chain, asking its chain ID once', async () => {
    const p = make()
    expect(await Promise.all([p.getBlockNumber(), p.getBlockNumber(), p.getBlockNumber()])).toEqual([0x1234, 0x1234, 0x1234])
    expect(await p.getBlockNumber()).toBe(0x1234)
    expect(node.methods.filter(m => m === 'eth_chainId')).toEqual(['eth_chainId'])
  })

  it('asks again after an endpoint failed to answer, instead of caching the failure', async () => {
    const p = make()
    node.fail = 1
    // send(), not getBlockNumber(): ethers caches a getBlockNumber result, failures included, for 250 ms
    await expect(p.send('eth_blockNumber', [])).rejects.toThrow()
    expect(await p.send('eth_blockNumber', [])).toBe('0x1234')
    expect(node.methods).toEqual(['eth_chainId', 'eth_blockNumber'])
  })
})

describe('the indexer builds every RPC client as a ChainCheckedProvider', () => {
  it('provider.ts and index.ts construct no bare JsonRpcProvider', () => {
    for (const f of ['provider.ts', 'index.ts']) {
      const src = readFileSync(join(__dirname, f), 'utf8')
      expect(src, f).not.toMatch(/new JsonRpcProvider\(/)
    }
  })

  it('the shared provider singleton refuses an endpoint on another chain', async () => {
    node.chainId = '0x1'
    vi.stubEnv('CHAIN', 'bnb')
    vi.stubEnv('BNB_RPC_URL', url)
    vi.resetModules()
    const { getProvider } = await import('./provider')
    await expect(getProvider().getBlockNumber()).rejects.toThrow(/reports chain 1, expected 56/)
    expect(node.methods).not.toContain('eth_blockNumber')
    vi.unstubAllEnvs()
  })
})
