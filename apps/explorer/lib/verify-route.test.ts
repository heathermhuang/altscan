import { afterEach, describe, expect, it, vi } from 'vitest'
import { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

/**
 * POST /api/v1/verify used to upsert `contracts.compiler_version` from the REQUEST body once
 * Sourcify confirmed the contract, so anyone could stamp an arbitrary compiler string onto a
 * verified contract (a production test wrote the form default v0.8.19 onto USDT and WBNB,
 * which are 0.4.18). The persisted value is now Sourcify's, and the request's is ignored.
 *
 * Real route + real verifier; only axios (Sourcify), the node, the DB and Redis are faked.
 */

const h = vi.hoisted(() => ({
  get: vi.fn(),
  inserted: [] as Array<Record<string, unknown>>,
  updated: [] as Array<Record<string, unknown>>,
  getCode: vi.fn(async (_address: string): Promise<string> => '0x6001'),
}))
vi.mock('axios', () => ({ default: { get: h.get } }))
// ioredis is not resolvable from apps/explorer; no Redis = the in-memory limiter.
vi.mock('../../../packages/explorer-core/src/redis-client', () => ({
  getRedis: () => null,
  isRedisUnavailable: () => false,
}))

const ORIGIN = 'https://eth.test'
const ADDRESS = '0xdAC17F958D2ee523a2206206994597C13D831ec7'
const SOURCIFY_VERSION = '0.4.18+commit.9cf6e910'
const FORM_DEFAULT = 'v0.8.19+commit.7dd6d404'

afterEach(() => {
  vi.resetModules()
  h.get.mockReset()
  h.getCode.mockReset().mockResolvedValue('0x6001')
  h.inserted.length = 0
  h.updated.length = 0
})

async function post(body: unknown) {
  vi.resetModules()
  const { schema } = await import('@altscan/db')
  vi.doMock('@/lib/db', () => ({
    db: {
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          h.inserted.push(v)
          return { onConflictDoUpdate: async ({ set }: { set: Record<string, unknown> }) => { h.updated.push(set) } }
        },
      }),
    },
    schema,
  }))
  vi.doMock('@/lib/chain', () => ({ chainConfig: { domain: 'eth.test', chainId: 1, name: 'Ethereum' } }))
  vi.doMock('@/lib/rpc', () => ({ getWebProvider: async () => ({ getCode: h.getCode }) }))
  const { POST } = await import('@/app/api/v1/verify/route')
  return POST(new Request(`${ORIGIN}/api/v1/verify`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'x-forwarded-for': '203.0.113.9' },
    body: JSON.stringify(body),
  }))
}

const sourcifyVerified = (compilation?: unknown) => ({
  status: 200,
  data: { match: 'match', chainId: '1', address: ADDRESS, ...(compilation === undefined ? {} : { compilation }) },
})

describe('POST /api/v1/verify saves the ABI and source Sourcify returns', () => {
  // Without them the address page's Code and Read views stayed empty after a successful verification.
  it('in the insert and in the update of a contract verified before', async () => {
    const abi = [{ type: 'function', name: 'transfer' }]
    h.get.mockResolvedValue({ status: 200, data: { match: 'match', abi, sources: { 'T.sol': { content: 'contract T {}' } }, compilation: { compilerVersion: SOURCIFY_VERSION, fullyQualifiedName: 'T.sol:T' } } })
    expect((await post({ address: ADDRESS })).status).toBe(200)
    expect(h.inserted[0]).toMatchObject({ abi, sourceCode: 'contract T {}', contractName: 'T' })
    expect(h.updated[0]).toMatchObject({ abi, sourceCode: 'contract T {}', contractName: 'T' })
  })
})

// A partial match leaves comments and names unproven, so the page and the API have to be able to tell the two apart.
describe('POST /api/v1/verify saves which kind of match Sourcify gave', () => {
  const answer = (match: string, extra: object = { sources: { 'T.sol': { content: 'contract T {}' } } }) =>
    ({ status: 200, data: { match, compilation: { compilerVersion: SOURCIFY_VERSION }, ...extra } })

  it.each([['exact_match', 'exact'], ['match', 'partial']])('%s is saved and answered as %s', async (match, verifyMatch) => {
    h.get.mockResolvedValue(answer(match))
    const res = await post({ address: ADDRESS })
    expect(await res.json()).toEqual({ success: true, match: 'sourcify', verifyMatch })
    expect(h.inserted[0].verifyMatch).toBe(verifyMatch)
    expect(h.updated[0].verifyMatch).toBe(verifyMatch)
  })

  // The update keeps the source saved before, which may have come from a partial match: it must not become "exact".
  // With no source saved there is nothing to protect, and leaving the label would keep "partial" for good.
  it('an exact match that brings no source relabels only a row with no source saved', async () => {
    h.get.mockResolvedValue(answer('exact_match', {}))
    await post({ address: ADDRESS })
    expect(h.inserted[0].verifyMatch).toBe('exact')
    const set = h.updated[0].verifyMatch as SQL
    expect(set).toBeInstanceOf(SQL)
    expect(new PgDialect().sqlToQuery(set)).toMatchObject({
      sql: `CASE WHEN "contracts"."source_code" IS NULL THEN 'exact' ELSE "contracts"."verify_match" END`, params: [],
    })
  })
})

// Anyone can ask for a contract to be verified again, and Sourcify's answer can lack a part or have it over the cap.
describe('POST /api/v1/verify on a contract saved before', () => {
  it('leaves alone what this answer does not have', async () => {
    h.get.mockResolvedValue(sourcifyVerified())
    expect((await post({ address: ADDRESS })).status).toBe(200)
    expect(Object.keys(h.updated[0]).sort()).toEqual(['bytecode', 'verifiedAt', 'verifyMatch', 'verifySource'])
  })
})

describe('POST /api/v1/verify saves the contract\'s code from the chain', () => {
  it('in the insert and the update', async () => {
    h.get.mockResolvedValue(sourcifyVerified())
    await post({ address: ADDRESS })
    expect(h.getCode).toHaveBeenCalledWith(ADDRESS.toLowerCase())
    expect(h.inserted[0].bytecode).toBe('0x6001')
    expect(h.updated[0].bytecode).toBe('0x6001')
  })

  it.each([
    ['the node fails', async () => { throw new Error('rpc down') }],
    ['the node has no code there', async () => '0x'],
    ['the node answers garbage', async () => '0x0'],
  ])('still verifies, and keeps the saved code, when %s', async (_label, getCode) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.get.mockResolvedValue(sourcifyVerified())
    h.getCode.mockImplementation(getCode)
    expect((await post({ address: ADDRESS })).status).toBe(200)
    expect(h.inserted[0].bytecode).toBe('0x')
    expect(h.updated[0]).not.toHaveProperty('bytecode')
  })
})

describe('POST /api/v1/verify persists Sourcify\'s compiler version, never the request\'s', () => {
  it('stores Sourcify\'s value in the insert and the conflict update when the request sends a different one', async () => {
    h.get.mockResolvedValue(sourcifyVerified({ compilerVersion: SOURCIFY_VERSION }))
    const res = await post({ address: ADDRESS, compilerVersion: FORM_DEFAULT })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, match: 'sourcify', verifyMatch: 'partial' })
    expect(h.inserted).toHaveLength(1)
    expect(h.inserted[0].compilerVersion).toBe(SOURCIFY_VERSION)
    expect(h.updated[0].compilerVersion).toBe(SOURCIFY_VERSION)
    expect(JSON.stringify([h.inserted, h.updated])).not.toContain(FORM_DEFAULT)
  })

  it('stores null, not the request\'s value, when Sourcify reports no compiler version', async () => {
    h.get.mockResolvedValue(sourcifyVerified())
    const res = await post({ address: ADDRESS, compilerVersion: FORM_DEFAULT })
    expect(res.status).toBe(200)
    expect(h.inserted[0].compilerVersion).toBeNull()
    expect(h.updated[0]).not.toHaveProperty('compilerVersion')
  })

  it('still lowercases the address and keeps accepting a request with no compilerVersion', async () => {
    h.get.mockResolvedValue(sourcifyVerified({ compilerVersion: SOURCIFY_VERSION }))
    const res = await post({ address: ADDRESS })
    expect(res.status).toBe(200)
    expect(h.inserted[0]).toMatchObject({ address: ADDRESS.toLowerCase(), compilerVersion: SOURCIFY_VERSION })
  })

  it('writes nothing when Sourcify does not have the contract', async () => {
    h.get.mockResolvedValue({ status: 404, data: { match: null } })
    const res = await post({ address: ADDRESS, compilerVersion: FORM_DEFAULT })
    expect(res.status).toBe(422)
    expect(h.inserted).toHaveLength(0)
  })
})
