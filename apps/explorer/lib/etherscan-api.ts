/**
 * GET /api?module=…&action=… : a subset of Etherscan's API, so a tool written for Etherscan can
 * point at this explorer. Bodies follow Etherscan's: `{ status, message, result }`, and for
 * module=proxy the node's raw answer in a JSON-RPC envelope. Like Etherscan, a bad request is a
 * 200 with status "0"; only "could not read right now" is a 503.
 *
 * Where each answer comes from:
 *  - proxy, balance, gettxreceiptstatus: the node, so they reach whatever history it serves.
 *  - txlist, tokentx: the index, which keeps recent blocks only. Etherscan's envelope has no
 *    place to say that, and its clients would read a short list as the whole history, so both
 *    add two top-level fields: `indexedFromBlock`, and `startBlockIndexed` (false when the asked
 *    block range starts below it; null when unknown). True says only that: the index can still
 *    be behind the tip.
 *  - getabi, getsourcecode: this explorer's verified-contract registry.
 *  - tokentx with contractaddress and no address: every transfer of that token, as Etherscan answers it.
 *
 * A field the index does not hold is left out, never filled in (cumulativeGasUsed, functionName,
 * a transfer's transaction fields once its transaction row is gone): a placeholder would be read
 * as fact. A parameter that would change the answer and is not supported is refused, never
 * dropped (balance's `tag`, eth_call's `from`, a `chainid` that is not this chain's). `apikey`
 * is accepted and ignored; requests are limited per client IP (app/api/route.ts).
 */
import { getCreateAddress, type PerformActionRequest } from 'ethers'
import { apiJson } from './api-serialize'
import { ETHERSCAN_MAX_OFFSET, ETHERSCAN_MAX_WINDOW } from './api-limits'
import { safeBigInt } from './format'
import { isHexAddress, isHexHash } from './hex'
import { swallow } from './observability'
import { isDefinitiveRevert } from './token-text-call'
import { inputMayBeTruncated } from './tx-view'

export type BlockRange = { blockFrom: number | undefined; blockTo: number | undefined }
export type ListPage = { order: 'asc' | 'desc'; limit: number; offset: number }

export type TxRow = {
  hash: string
  blockNumber: number
  blockHash: string | null
  fromAddress: string
  toAddress: string | null
  value: string
  gas: bigint
  gasPrice: string
  gasUsed: bigint
  input: string
  status: boolean
  methodId: string | null
  txIndex: number
  nonce: number | null
  timestamp: Date
  bodyPruned: boolean
}

export type TransferRow = {
  txHash: string
  blockNumber: number
  blockHash: string | null
  fromAddress: string
  toAddress: string
  tokenAddress: string
  value: string
  timestamp: Date
  /** null when the index has no metadata for the token (or only its failed-fetch placeholder). */
  tokenName: string | null
  tokenSymbol: string | null
  tokenDecimals: number | null
  /** The transfer's transaction, when the index still holds its row. */
  tx: Pick<TxRow, 'txIndex' | 'nonce' | 'gas' | 'gasPrice' | 'gasUsed' | 'methodId'> | null
}

export type ContractRow = {
  /** A verified contract can be stored without its ABI or source (lib/verifier.ts). */
  verified: boolean
  abi: unknown
  sourceCode: string | null
  compilerVersion: string | null
  license: string | null
  /** null for a contract verified before the registry stored names. */
  contractName: string | null
}

/** Everything the handlers read. Each may reject; the handler answers 503. lib/etherscan-data.ts is the real one. */
export type EtherscanDeps = {
  chainId: number
  /** The node's raw JSON-RPC result for an ethers action. */
  rpc(request: PerformActionRequest): Promise<unknown>
  txs(address: string, range: BlockRange, page: ListPage): Promise<TxRow[]>
  /** ERC-20 transfers of `address`, of `token`, or of both; at least one is set. */
  transfers(address: string | undefined, token: string | undefined, range: BlockRange, page: ListPage): Promise<TransferRow[]>
  contract(address: string): Promise<ContractRow | null>
  /** First block the index still holds; null when unknown. */
  cutoffBlock(): Promise<number | null>
  tip(): Promise<number | null>
}

const UNAVAILABLE = { status: 503, headers: { 'Retry-After': '30' } }
const UNAVAILABLE_TEXT = 'Temporarily unavailable, retry shortly'

const ok = (result: unknown, extra?: object) => apiJson({ status: '1', message: 'OK', result, ...extra })
const notOk = (result: string) => apiJson({ status: '0', message: 'NOTOK', result })
const unavailable = () => apiJson({ status: '0', message: 'NOTOK', result: `Error! ${UNAVAILABLE_TEXT}` }, UNAVAILABLE)

const rpcResult = (result: unknown) => apiJson({ jsonrpc: '2.0', id: 1, result })
const rpcError = (error: { code: number; message: string; data?: string }, init?: ResponseInit) =>
  apiJson({ jsonrpc: '2.0', id: 1, error }, init)
const badParams = (message: string) => rpcError({ code: -32602, message })

type Handler = (p: URLSearchParams, deps: EtherscanDeps) => Promise<Response>

function addressParam(p: URLSearchParams, name = 'address'): string | null {
  const raw = p.get(name) ?? ''
  return isHexAddress(raw) ? raw.toLowerCase() : null
}

function hashParam(p: URLSearchParams): string | null {
  const raw = p.get('txhash') ?? ''
  return isHexHash(raw) ? raw.toLowerCase() : null
}

const TAG = /^(latest|earliest|pending|safe|finalized|0x[0-9a-f]{1,16})$/
function tagParam(p: URLSearchParams): string | null {
  const tag = (p.get('tag') ?? 'latest').toLowerCase()
  return TAG.test(tag) ? tag : null
}

/** Largest eth_call calldata, in bytes: the cap POST /api/v1/contracts/:address/call puts on its arguments. */
const MAX_CALL_DATA_BYTES = 10_240

// ── list paging ────────────────────────────────────────────────────────────────

/**
 * Etherscan's "every block" idiom is endblock=99999999, and BNB Chain is past that block: exactly
 * that value means no upper bound, not a cut that hides every current block. Any other endblock
 * is the bound it says.
 */
const OPEN_ENDBLOCK = 99_999_999

function listParams(p: URLSearchParams): { range: BlockRange; page: ListPage } | { error: string } {
  const block = (name: string) => {
    const raw = p.get(name)
    return raw === null ? undefined : /^\d{1,12}$/.test(raw) ? Number(raw) : NaN
  }
  const start = block('startblock')
  const end = block('endblock')
  if (Number.isNaN(start) || Number.isNaN(end)) return { error: 'Error! Invalid block number' }

  const count = (name: string, fallback: number) => {
    const raw = p.get(name)
    return raw === null ? fallback : /^\d{1,6}$/.test(raw) ? Number(raw) : NaN
  }
  const pageNo = count('page', 1)
  const size = count('offset', ETHERSCAN_MAX_OFFSET)
  if (!(pageNo >= 1) || !(size >= 1)) return { error: 'Error! Invalid page or offset' }
  // Refused, not clamped: a client that asks for 10,000 rows and gets 1,000 takes them for the lot.
  if (size > ETHERSCAN_MAX_OFFSET) return { error: `Error! offset must be ${ETHERSCAN_MAX_OFFSET} or less; page through larger results` }
  if (pageNo * size > ETHERSCAN_MAX_WINDOW) {
    return { error: `Result window is too large, PageNo x Offset size must be less than or equal to ${ETHERSCAN_MAX_WINDOW}` }
  }

  const sort = (p.get('sort') ?? 'asc').toLowerCase()
  if (sort !== 'asc' && sort !== 'desc') return { error: 'Error! Invalid sort' }

  return {
    range: { blockFrom: start || undefined, blockTo: end === OPEN_ENDBLOCK ? undefined : end },
    page: { order: sort, limit: size, offset: (pageNo - 1) * size },
  }
}

/** The list envelope: Etherscan's, plus where the index starts and whether the asked range starts inside it. */
function listResponse(result: object[], range: BlockRange, cutoff: number | null): Response {
  const coverage = {
    indexedFromBlock: cutoff,
    startBlockIndexed: cutoff === null ? null : (range.blockFrom ?? 0) >= cutoff,
  }
  return result.length > 0
    ? ok(result, coverage)
    : apiJson({ status: '0', message: 'No transactions found', result, ...coverage })
}

const unixSeconds = (t: Date) => String(Math.floor(t.getTime() / 1000))
const confirmations = (tip: number | null, block: number) => (tip === null ? {} : { confirmations: String(Math.max(0, tip - block)) })

function txFields(r: TxRow, tip: number | null) {
  return {
    blockNumber: String(r.blockNumber),
    timeStamp: unixSeconds(r.timestamp),
    hash: r.hash,
    ...(r.nonce === null ? {} : { nonce: String(r.nonce) }),
    ...(r.blockHash ? { blockHash: r.blockHash } : {}),
    transactionIndex: String(r.txIndex),
    from: r.fromAddress,
    to: r.toAddress ?? '',
    // numeric(78,18): wei with a decimal tail that BigInt() throws on.
    value: safeBigInt(r.value).toString(),
    gas: r.gas.toString(),
    gasPrice: r.gasPrice,
    isError: r.status ? '0' : '1',
    txreceipt_status: r.status ? '1' : '0',
    input: r.input,
    // The index keeps the first 500 characters of calldata, and none of a pruned body.
    inputTruncated: r.bodyPruned || inputMayBeTruncated(r.input),
    // A node sets a creation's address from sender and nonce whether or not it succeeded.
    ...(r.toAddress !== null
      ? { contractAddress: '' }
      : r.nonce === null ? {} : { contractAddress: getCreateAddress({ from: r.fromAddress, nonce: r.nonce }).toLowerCase() }),
    gasUsed: r.gasUsed.toString(),
    ...confirmations(tip, r.blockNumber),
    methodId: r.methodId ?? '0x',
  }
}

function transferFields(r: TransferRow, tip: number | null) {
  return {
    blockNumber: String(r.blockNumber),
    timeStamp: unixSeconds(r.timestamp),
    hash: r.txHash,
    ...(r.tx?.nonce == null ? {} : { nonce: String(r.tx.nonce) }),
    ...(r.blockHash ? { blockHash: r.blockHash } : {}),
    from: r.fromAddress,
    contractAddress: r.tokenAddress,
    to: r.toAddress,
    value: safeBigInt(r.value).toString(),
    ...(r.tokenName === null ? {} : { tokenName: r.tokenName }),
    ...(r.tokenSymbol === null ? {} : { tokenSymbol: r.tokenSymbol }),
    ...(r.tokenDecimals === null ? {} : { tokenDecimal: String(r.tokenDecimals) }),
    ...(r.tx === null ? {} : {
      transactionIndex: String(r.tx.txIndex),
      gas: r.tx.gas.toString(),
      gasPrice: r.tx.gasPrice,
      gasUsed: r.tx.gasUsed.toString(),
      methodId: r.tx.methodId ?? '0x',
    }),
    // What Etherscan itself answers in this field.
    input: 'deprecated',
    ...confirmations(tip, r.blockNumber),
  }
}

// ── handlers ───────────────────────────────────────────────────────────────────

const INVALID_ADDRESS = 'Error! Invalid address format'

const account: Record<string, Handler> = {
  async balance(p, deps) {
    const address = addressParam(p)
    if (!address) return notOk(INVALID_ADDRESS)
    // Refused, not ignored: the latest balance answered for another block would be read as that block's.
    if ((p.get('tag') ?? 'latest').toLowerCase() !== 'latest') return notOk('Error! Only tag=latest is supported')
    const raw = await deps.rpc({ method: 'getBalance', address, blockTag: 'latest' })
    return ok(BigInt(raw as string).toString())
  },

  async txlist(p, deps) {
    const address = addressParam(p)
    if (!address) return notOk(INVALID_ADDRESS)
    const list = listParams(p)
    if ('error' in list) return notOk(list.error)
    const [rows, cutoff, tip] = await Promise.all([deps.txs(address, list.range, list.page), deps.cutoffBlock(), deps.tip()])
    return listResponse(rows.map((r) => txFields(r, tip)), list.range, cutoff)
  },

  async tokentx(p, deps) {
    const token = p.has('contractaddress') ? addressParam(p, 'contractaddress') : undefined
    if (token === null) return notOk('Error! Invalid contract address format')
    // Etherscan takes either or both: an address's transfers, a token's, or one address's of one token.
    const address = p.has('address') || !token ? addressParam(p) : undefined
    if (address === null) return notOk(INVALID_ADDRESS)
    const list = listParams(p)
    if ('error' in list) return notOk(list.error)
    const [rows, cutoff, tip] = await Promise.all([deps.transfers(address, token, list.range, list.page), deps.cutoffBlock(), deps.tip()])
    return listResponse(rows.map((r) => transferFields(r, tip)), list.range, cutoff)
  },
}

const NOT_VERIFIED = 'Contract source code not verified'
const ABI_NOT_STORED = 'Contract source code verified, but this explorer does not hold its ABI'
/** Rows from before the registry stored real jsonb hold the ABI as a JSON string already. */
const abiText = (abi: unknown) => (typeof abi === 'string' ? abi : JSON.stringify(abi))

const contract: Record<string, Handler> = {
  async getabi(p, deps) {
    const address = addressParam(p)
    if (!address) return notOk(INVALID_ADDRESS)
    const row = await deps.contract(address)
    return row?.abi ? ok(abiText(row.abi)) : notOk(row?.verified ? ABI_NOT_STORED : NOT_VERIFIED)
  },

  async getsourcecode(p, deps) {
    const address = addressParam(p)
    if (!address) return notOk(INVALID_ADDRESS)
    const row = await deps.contract(address)
    return ok([{
      SourceCode: row?.sourceCode ?? '',
      // Empty for an unverified contract, as Etherscan answers it; left out when verified before names were stored.
      ...(row?.verified && row.contractName === null ? {} : { ContractName: row?.contractName ?? '' }),
      ABI: row?.abi ? abiText(row.abi) : row?.verified ? ABI_NOT_STORED : NOT_VERIFIED,
      CompilerVersion: row?.compilerVersion ?? '',
      LicenseType: row?.license ?? '',
    }])
  },
}

const transaction: Record<string, Handler> = {
  async gettxreceiptstatus(p, deps) {
    const hash = hashParam(p)
    if (!hash) return notOk('Error! Invalid transaction hash format')
    const receipt = await deps.rpc({ method: 'getTransactionReceipt', hash }) as { status?: string } | null
    // No receipt, or a pre-Byzantium one with no status: empty, as Etherscan answers it.
    return ok({ status: receipt?.status ? String(Number(receipt.status)) : '' })
  },
}

/** A proxy action: its validated node request, or the reason it is refused. */
const proxyRequests: Record<string, (p: URLSearchParams) => PerformActionRequest | string> = {
  eth_blocknumber: () => ({ method: 'getBlockNumber' }),
  eth_gasprice: () => ({ method: 'getGasPrice' }),
  eth_getblockbynumber(p) {
    const blockTag = tagParam(p)
    const full = (p.get('boolean') ?? 'false').toLowerCase()
    if (!blockTag) return 'invalid tag'
    // A block with its transactions in full is megabytes, held in memory per request. Hashes only.
    if (full !== 'false') return 'boolean=true is not supported: the block lists transaction hashes, read each with eth_getTransactionByHash'
    return { method: 'getBlock', blockTag, includeTransactions: false }
  },
  eth_gettransactionbyhash(p) {
    const hash = hashParam(p)
    return hash ? { method: 'getTransaction', hash } : 'invalid txhash'
  },
  eth_gettransactionreceipt(p) {
    const hash = hashParam(p)
    return hash ? { method: 'getTransactionReceipt', hash } : 'invalid txhash'
  },
  eth_gettransactioncount(p) {
    const address = addressParam(p)
    const blockTag = tagParam(p)
    return address && blockTag ? { method: 'getTransactionCount', address, blockTag } : 'invalid address or tag'
  },
  eth_getcode(p) {
    const address = addressParam(p)
    const blockTag = tagParam(p)
    return address && blockTag ? { method: 'getCode', address, blockTag } : 'invalid address or tag'
  },
  eth_call(p) {
    const to = addressParam(p, 'to')
    const blockTag = tagParam(p)
    const data = p.get('data') ?? ''
    if (!to || !blockTag) return 'invalid to or tag'
    // Refused, not dropped: the call without them is a different call, and its answer would pass for theirs.
    const extra = ['from', 'value', 'gas', 'gasPrice'].find((name) => p.has(name))
    if (extra) return `${extra} is not supported: eth_call takes to, data and tag`
    if (!/^0x([0-9a-fA-F]{2})*$/.test(data)) return 'data must be 0x-prefixed hex bytes'
    if (data.length > 2 + 2 * MAX_CALL_DATA_BYTES) return `data is limited to ${MAX_CALL_DATA_BYTES} bytes`
    return { method: 'call', transaction: { to, data }, blockTag }
  },
}

async function proxy(action: string, p: URLSearchParams, deps: EtherscanDeps): Promise<Response> {
  const request = proxyRequests[action](p)
  if (typeof request === 'string') return badParams(request)
  try {
    return rpcResult(await deps.rpc(request))
  } catch (e) {
    // A revert is the call's answer. Anything else is the transport's (a throttled node is a
    // CALL_EXCEPTION too), and its message can carry the RPC URL, key included: never echoed.
    if (isDefinitiveRevert(e)) {
      const err = e as { data?: unknown }
      return rpcError({ code: 3, message: 'execution reverted', ...(typeof err.data === 'string' ? { data: err.data } : {}) })
    }
    return rpcError({ code: -32000, message: UNAVAILABLE_TEXT }, UNAVAILABLE)
  }
}

const MODULES: Record<string, Record<string, Handler>> = { account, contract, transaction }

export async function handleEtherscan(p: URLSearchParams, deps: EtherscanDeps): Promise<Response> {
  const moduleName = (p.get('module') ?? '').toLowerCase()
  const action = (p.get('action') ?? '').toLowerCase()

  // Etherscan's V2 picks the chain with chainid. This host serves one; another chain's id gets no data.
  const chainid = p.get('chainid')
  if (chainid !== null && chainid !== String(deps.chainId)) {
    const message = `chainid ${deps.chainId} is the only chain served here`
    return moduleName === 'proxy' ? badParams(message) : notOk(`Error! ${message}`)
  }

  if (moduleName === 'proxy' && Object.hasOwn(proxyRequests, action)) return proxy(action, p, deps)

  const handler = Object.hasOwn(MODULES, moduleName) && Object.hasOwn(MODULES[moduleName], action)
    ? MODULES[moduleName][action]
    : null
  if (!handler) return notOk('Error! Missing Or invalid Module name or Action name')
  try {
    return await handler(p, deps)
  } catch (e) {
    swallow('api/etherscan', e)
    return unavailable()
  }
}
