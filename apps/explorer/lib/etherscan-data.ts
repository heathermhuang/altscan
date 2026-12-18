/**
 * What GET /api (lib/etherscan-api.ts) reads: the node, the index and the contract registry.
 */
import { eq, gte, inArray, isNull } from 'drizzle-orm'
import type { PerformActionRequest } from 'ethers'
import { db, schema } from './db'
import { selectByAddress, selectInTimeOrder } from './address-query'
import { rangeConditions } from './block-range'
import { chainConfig } from './chain'
import { fetchChainTip } from './chain-tip'
import type { EtherscanDeps } from './etherscan-api'
import { freshFor } from './live-lists'
import { getRetentionCutoff } from './retention'
import { getWebProvider } from './rpc'
import { PLACEHOLDER_SYMBOL } from './token-metadata'

/**
 * Node calls in flight for this endpoint, per process. Past the cap a call is refused (the
 * handler answers 503) instead of queued: a slow node would otherwise hold every request open,
 * and their bodies with them, against a 1280 MB heap (the reasoning of lib/api-tx-lookup.ts).
 * Every call settles: the provider times each request out.
 */
const MAX_NODE_CALLS = 8
let nodeCalls = 0

async function rpc(request: PerformActionRequest): Promise<unknown> {
  if (nodeCalls >= MAX_NODE_CALLS) throw new Error('etherscan api: node calls at capacity')
  nodeCalls++
  try {
    // _perform is the provider's raw JSON-RPC answer, which is what module=proxy returns.
    return await (await getWebProvider())._perform(request)
  } finally {
    nodeCalls--
  }
}

/**
 * txlist / tokentx reads in flight, per process. A deep page (page x offset up to 10,000) reads
 * 10,000 rows from each side of the address and takes ~1.4 s cold on ETH. On 2026-12-16 one client
 * kept ~7 of them running, which pushed every read past the 15 s statement timeout. Past the cap a
 * read is refused at once (the handler answers 503 with Retry-After), so the admitted ones finish.
 */
const MAX_LIST_READS = 4
let listReads = 0

async function listRead<T>(read: () => Promise<T>): Promise<T> {
  if (listReads >= MAX_LIST_READS) throw new Error('etherscan api: list reads at capacity')
  listReads++
  try {
    return await read()
  } finally {
    listReads--
  }
}

async function blockHashes(numbers: number[]): Promise<Map<number, string>> {
  const unique = [...new Set(numbers)]
  if (unique.length === 0) return new Map()
  const rows = await db.select({ number: schema.blocks.number, hash: schema.blocks.hash })
    .from(schema.blocks).where(inArray(schema.blocks.number, unique))
  return new Map(rows.map((r) => [r.number, r.hash]))
}

export const etherscanDeps: EtherscanDeps = {
  chainId: chainConfig.chainId,
  rpc,

  txs: (address, range, page) => listRead(async () => {
    const [conditions, cutoff] = await Promise.all([rangeConditions(schema.transactions, range, true), getRetentionCutoff()])
    // Start at the retention floor, as POST /api/v1/query does: an oldest-first walk (this
    // endpoint's default order) otherwise steps over every row a prune has deleted but not vacuumed.
    if (cutoff) conditions.push(gte(schema.transactions.blockNumber, cutoff.block), gte(schema.transactions.timestamp, cutoff.floor))
    const rows = await selectByAddress(db, schema.transactions, address, conditions, { ...page, tieBreak: schema.transactions.txIndex }) as
      (typeof schema.transactions.$inferSelect)[]
    const hashes = await blockHashes(rows.map((r) => r.blockNumber))
    return rows.map((r) => ({ ...r, blockHash: hashes.get(r.blockNumber) ?? null }))
  }),

  transfers: (address, token, range, page) => listRead(async () => {
    const [conditions, cutoff] = await Promise.all([rangeConditions(schema.tokenTransfers, range, true), getRetentionCutoff()])
    // The floor txs() starts at: retention keeps the whole partition the cutoff falls in, so rows below it linger.
    if (cutoff) conditions.push(gte(schema.tokenTransfers.blockNumber, cutoff.block), gte(schema.tokenTransfers.timestamp, cutoff.floor))
    // ERC-20 only, as Etherscan's tokentx is: an NFT transfer carries a token id.
    conditions.push(isNull(schema.tokenTransfers.tokenId))
    if (token) conditions.push(eq(schema.tokenTransfers.tokenAddress, token))
    const order = { ...page, tieBreak: schema.tokenTransfers.logIndex }
    // A token alone walks its (token_address, timestamp) index, as POST /api/v1/query's filter.tokenAddress does.
    const rows = await (address
      ? selectByAddress(db, schema.tokenTransfers, address, conditions, order)
      : selectInTimeOrder(db, schema.tokenTransfers, conditions, order)) as (typeof schema.tokenTransfers.$inferSelect)[]
    const tokenAddresses = [...new Set(rows.map((r) => r.tokenAddress))]
    const txHashes = [...new Set(rows.map((r) => r.txHash))]
    const [hashes, txRows, tokens] = await Promise.all([
      blockHashes(rows.map((r) => r.blockNumber)),
      // Primary-key lookups, one page of them at most.
      txHashes.length === 0 ? [] : db
        .select({
          hash: schema.transactions.hash, txIndex: schema.transactions.txIndex, nonce: schema.transactions.nonce,
          gas: schema.transactions.gas, gasPrice: schema.transactions.gasPrice, gasUsed: schema.transactions.gasUsed,
          methodId: schema.transactions.methodId,
        })
        .from(schema.transactions).where(inArray(schema.transactions.hash, txHashes)),
      tokenAddresses.length === 0 ? [] : db
        .select({ address: schema.tokens.address, name: schema.tokens.name, symbol: schema.tokens.symbol, decimals: schema.tokens.decimals })
        .from(schema.tokens).where(inArray(schema.tokens.address, tokenAddresses)),
    ])
    // A token whose metadata fetch failed is stored as Unknown / ??? with the default 18 decimals: no metadata.
    const txByHash = new Map(txRows.map((t) => [t.hash, t]))
    const meta = new Map(tokens.filter((t) => t.symbol !== PLACEHOLDER_SYMBOL).map((t) => [t.address, t]))
    return rows.map((r) => {
      const t = meta.get(r.tokenAddress)
      return {
        ...r,
        blockHash: hashes.get(r.blockNumber) ?? null,
        tokenName: t?.name ?? null,
        tokenSymbol: t?.symbol ?? null,
        tokenDecimals: t?.decimals ?? null,
        tx: txByHash.get(r.txHash) ?? null,
      }
    })
  }),

  async contract(address) {
    const [row] = await db
      .select({
        verifiedAt: schema.contracts.verifiedAt,
        abi: schema.contracts.abi,
        sourceCode: schema.contracts.sourceCode,
        compilerVersion: schema.contracts.compilerVersion,
        license: schema.contracts.license,
        contractName: schema.contracts.contractName,
      })
      .from(schema.contracts).where(eq(schema.contracts.address, address)).limit(1)
    return row ? { ...row, verified: row.verifiedAt !== null } : null
  },

  cutoffBlock: async () => (await getRetentionCutoff())?.block ?? null,

  // One node call serves every list request for this long; never rejects (null when unknown).
  tip: freshFor(3000, fetchChainTip),
}
