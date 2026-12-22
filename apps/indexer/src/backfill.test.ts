import http from 'node:http'
import { inspect } from 'node:util'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'

// The CLI runs on import. Real ethers and the real provider module against a local stub node that
// fails every call; the database writers are replaced, so nothing here reaches a database.
const KEY = 'FAKEKEY0123456789'
const mocks = vi.hoisted(() => ({ processBlock: vi.fn(), flushTransferWriter: vi.fn() }))
vi.mock('dotenv/config', () => ({}))
vi.mock('./block-processor', () => ({ processBlock: mocks.processBlock }))
vi.mock('./transfer-writer', () => ({
  ASYNC_TT_WRITER: true,
  TT_QUEUE_HIGH_WATER_ROWS: 1,
  TT_QUEUE_HIGH_WATER_BLOCKS: 1,
  initTransferWriter: vi.fn(),
  flushTransferWriter: mocks.flushTransferWriter,
  getTransferQueueDepth: () => ({ rows: 0, blocks: 0 }),
}))

const argv = process.argv
let server: http.Server | undefined
afterEach(async () => {
  process.argv = argv
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
})

it('logs a failed block and a fatal error without the RPC URL', async () => {
  server = http.createServer((req, res) => { req.resume(); res.writeHead(500); res.end('down') })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  vi.stubEnv('CHAIN', 'bnb')
  vi.stubEnv('BNB_RPC_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/${KEY}`)
  process.argv = ['node', 'backfill.js', '5', '5']

  const logged: string[] = []
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    logged.push(args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 6 }))).join(' '))
  })
  const exited = new Promise<number | undefined>((resolve) => {
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { resolve(code) }) as never)
  })
  mocks.processBlock.mockImplementation((n: number, provider: { getBlock(n: number): Promise<unknown> }) => provider.getBlock(n))
  mocks.flushTransferWriter.mockImplementation(async () => {
    const { getProvider } = await import('./provider')
    await getProvider().getBlock(6)
  })

  await import('./backfill')
  expect(await exited).toBe(1)
  expect(logged).toHaveLength(2)
  expect(logged[0]).toMatch(/Block 5 failed:.*server response 500/)
  expect(logged[1]).toMatch(/Fatal error:.*server response 500/)
  expect(logged.join('\n')).not.toContain(KEY)
})
