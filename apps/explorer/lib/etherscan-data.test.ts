import { beforeEach, describe, expect, it, vi } from 'vitest'

// Every list read parks on a promise the test resolves, so the reads stay in flight.
const pending: Array<() => void> = []
const park = () => new Promise<unknown[]>((resolve) => { pending.push(() => resolve([])) })
vi.mock('./address-query', () => ({ selectByAddress: vi.fn(park), selectInTimeOrder: vi.fn(park) }))
vi.mock('./block-range', () => ({ rangeConditions: vi.fn(async () => []) }))
vi.mock('./retention', () => ({ getRetentionCutoff: vi.fn(async () => null) }))

const { etherscanDeps } = await import('./etherscan-data')
const page = { order: 'desc' as const, limit: 2, offset: 9998 }
const range = { blockFrom: undefined, blockTo: undefined }
const read = (i: number) =>
  i % 2 ? etherscanDeps.txs('0xabc', range, page) : etherscanDeps.transfers('0xabc', '0xdef', range, page)

beforeEach(() => { pending.splice(0).forEach((done) => done()) })

describe('etherscan list reads', () => {
  it('refuses a read past 4 in flight at once, and admits one again when a slot frees', async () => {
    const admitted = [0, 1, 2, 3].map(read)
    await vi.waitFor(() => expect(pending).toHaveLength(4))
    await expect(read(4)).rejects.toThrow(/capacity/)
    await expect(read(5)).rejects.toThrow(/capacity/)

    pending.shift()!()
    await admitted[0]
    const next = read(6)
    await vi.waitFor(() => expect(pending).toHaveLength(4))
    pending.splice(0).forEach((done) => done())
    await expect(Promise.all([...admitted.slice(1), next])).resolves.toHaveLength(4)
  })

  it('frees the slot when a read fails', async () => {
    const { selectByAddress } = await import('./address-query')
    vi.mocked(selectByAddress).mockRejectedValueOnce(new Error('statement timeout'))
    await expect(read(1)).rejects.toThrow(/statement timeout/)
    const ok = [0, 1, 2, 3].map(read)
    await vi.waitFor(() => expect(pending).toHaveLength(4))
    pending.splice(0).forEach((done) => done())
    await expect(Promise.all(ok)).resolves.toHaveLength(4)
  })
})
