import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { JsonRpcProvider } from 'ethers'

/**
 * processBlock must refuse a block that does not fit the stored chain, before its
 * first write, so failover tries another endpoint instead of storing a splice of
 * two forks (2026-12-20 audit, finding 1).
 *
 * The db is an in-memory fake: blocks keyed by number (ON CONFLICT DO NOTHING, as
 * the real insert), transactions keyed by hash. Nothing connects to Postgres or RPC.
 */
const { store, webhookCalls } = vi.hoisted(() => ({
  store: {
    blocks: new Map<number, { number: number; hash: string; parentHash: string }>(),
    transactions: new Map<string, number>(),
  },
  webhookCalls: [] as number[],
}))

vi.mock('./db', async importOriginal => {
  const actual = await importOriginal<typeof import('./db')>()
  const { schema } = actual
  const db = {
    // Every stored row, in height order. The continuity check looks only at the
    // heights it cares about, so the fake need not evaluate the WHERE clause.
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: async () => [...store.blocks.values()].sort((a, b) => a.number - b.number),
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (input: any) => {
        const rows: any[] = Array.isArray(input) ? input : [input]
        const run = async () => {
          if (table === schema.blocks) {
            for (const r of rows) if (!store.blocks.has(r.number)) store.blocks.set(r.number, { number: r.number, hash: r.hash, parentHash: r.parentHash })
            return []
          }
          if (table === schema.transactions) {
            for (const r of rows) store.transactions.set(r.hash, r.blockNumber)
            return []
          }
          return []
        }
        const q: any = {
          onConflictDoNothing: () => q,
          returning: () => run(),
          then: (res: any, rej: any) => run().then(res, rej),
        }
        return q
      },
    }),
  }
  return { ...actual, getDb: () => db, getWriterDb: () => db }
})
vi.mock('./webhook-notifier', () => ({
  notifyWebhooks: vi.fn(async (_txs: unknown, blockNumber: number) => { webhookCalls.push(blockNumber) }),
}))
vi.mock('./transfer-writer', () => ({ ASYNC_TT_WRITER: true, enqueueTransferWrite: vi.fn() }))
vi.mock('./address-activity', () => ({ enqueueAddressActivity: vi.fn() }))

import { processBlock } from './block-processor'

const ADDR = '0x' + '11'.repeat(20)
const hash = (fork: 'c' | 'f', n: number) => '0x' + (fork === 'c' ? 'cc' : 'ff') + n.toString(16).padStart(62, '0')
const txOf = (fork: 'c' | 'f', n: number) => '0x' + (fork === 'c' ? 'ca' : 'fa') + n.toString(16).padStart(62, '0')

type Hdr = { number: number; hash: string; parentHash: string; tx: string }
/** Canonical chain: c-n, parent c-(n-1). */
const C = (n: number): Hdr => ({ number: n, hash: hash('c', n), parentHash: hash('c', n - 1), tx: txOf('c', n) })
/** A fork that branches off the canonical chain after block 99. */
const F = (n: number): Hdr => ({ number: n, hash: hash('f', n), parentHash: n === 100 ? hash('c', 99) : hash('f', n - 1), tx: txOf('f', n) })

function endpoint(view: (n: number) => Hdr) {
  const p = {
    getBlock: async (n: number) => {
      const b = view(n)
      const tx = { hash: b.tx, from: ADDR, to: ADDR, value: 1n, gasLimit: 21000n, gasPrice: 1n, data: '0x', nonce: n, type: 2 }
      return {
        number: b.number, hash: b.hash, parentHash: b.parentHash, timestamp: 1_700_000_000 + n, miner: ADDR,
        gasUsed: 21000n, gasLimit: 30_000_000n, baseFeePerGas: 1n, transactions: [b.tx], prefetchedTransactions: [tx],
      }
    },
    send: async (method: string, params: unknown[]) => {
      if (method !== 'eth_getBlockReceipts') throw new Error(`unexpected ${method}`)
      const b = view(parseInt(String(params[0]), 16))
      return [{ transactionHash: b.tx, blockHash: b.hash, blockNumber: params[0], status: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x1', logs: [] }]
    },
  }
  return p as unknown as JsonRpcProvider
}

function store_(...blocks: Hdr[]) {
  for (const b of blocks) {
    store.blocks.set(b.number, { number: b.number, hash: b.hash, parentHash: b.parentHash })
    store.transactions.set(b.tx, b.number)
  }
}

/** Run processBlock and report whether it began writing and whether it threw. */
async function attempt(n: number, view: (n: number) => Hdr) {
  const wrote = vi.fn()
  const err = await processBlock(n, endpoint(view), false, wrote).then(() => null, (e: unknown) => e as Error)
  return { wrote: wrote.mock.calls.length > 0, err }
}

beforeEach(() => {
  store.blocks.clear()
  store.transactions.clear()
  webhookCalls.length = 0
})

describe('processBlock refuses a block from another fork before writing', () => {
  it('refuses a block whose parent is not the stored block below it', async () => {
    store_(C(99), C(100))
    const r = await attempt(101, F) // f-101's parent is f-100, but c-100 is stored

    expect(r.err?.message).toMatch(/parent/)
    expect(r.wrote, 'writes began, so failover cannot try another endpoint').toBe(false)
    expect(store.blocks.has(101)).toBe(false)
    expect(store.transactions.has(F(101).tx)).toBe(false)
  })

  it('refuses a different block at a height already stored, so its transactions and webhooks never land', async () => {
    store_(C(99), C(100))
    const r = await attempt(100, F) // f-100 fits c-99, but c-100 is stored at 100

    expect(r.err?.message).toMatch(/stored at that height/)
    expect(r.wrote).toBe(false)
    expect(store.blocks.get(100)?.hash).toBe(C(100).hash)
    expect(store.transactions.has(F(100).tx), "f-100's transaction stored under the row for c-100").toBe(false)
    expect(webhookCalls).toEqual([])
  })

  it('refuses a block that a stored block above it does not point at', async () => {
    // A worker further along the batch already stored c-102 (parallel workers).
    store_(C(99), C(100), C(102))
    const r = await attempt(101, n => (n === 101 ? { ...F(101), parentHash: hash('c', 100) } : C(n)))

    expect(r.err?.message).toMatch(/stored block 102/)
    expect(r.wrote).toBe(false)
    expect(store.blocks.has(101)).toBe(false)
  })

  it('still replays a block that is already stored with the same hash (replay-safe)', async () => {
    store_(C(99), C(100), C(101))
    const r = await attempt(100, C)
    expect(r.err).toBeNull()
    expect(r.wrote).toBe(true)
  })

  it('accepts a block whose hashes differ from the stored ones only in letter case', async () => {
    store_(C(99))
    const upper = (b: Hdr): Hdr => ({ ...b, hash: '0x' + b.hash.slice(2).toUpperCase(), parentHash: '0x' + b.parentHash.slice(2).toUpperCase() })
    const r = await attempt(100, n => upper(C(n)))
    expect(r.err).toBeNull()
  })

  it('checks nothing it cannot see: a neighbour not stored yet is not a refusal', async () => {
    // Parallel workers: 100 is still in flight when 101 is checked. The batch-level
    // check in index.ts (firstBreak) covers this case.
    const r = await attempt(101, F)
    expect(r.err).toBeNull()
  })

  it('two workers checked side by side can still store a splice, which firstBreak then finds', async () => {
    // What index.ts's batch check exists for: c-100 and f-101 are each checked
    // before the other is stored, so both land.
    const { firstBreak } = await import('./block-continuity')
    store_(C(99))
    const [a, b] = await Promise.all([attempt(100, C), attempt(101, F)])
    expect([a.err, b.err]).toEqual([null, null])
    expect(firstBreak([...store.blocks.values()].sort((x, y) => x.number - y.number))).toBe(101)
  })
})
