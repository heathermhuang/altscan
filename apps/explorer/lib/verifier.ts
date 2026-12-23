import axios from 'axios'
import type { ChainConfig } from '@altscan/chain-config'
import { swallow } from '@/lib/observability'
import { isHexAddress } from '@/lib/hex'

const SOURCIFY_BASE = 'https://sourcify.dev/server'

/**
 * The slice of the chain config the verifier needs. Callers pass it in so no call site can
 * forget to pick a chain: this module once hardcoded BNB's id (56), so ethscan.io checked
 * BNB Chain's Sourcify records and could never verify an Ethereum contract.
 */
type VerifierChain = Pick<ChainConfig, 'chainId' | 'name'>

/**
 * Sourcify API v2: `GET /v2/contract/{chainId}/{address}` is 200 with `match` of
 * `exact_match` (v1 "perfect") or `match` (v1 "partial") when the contract is verified, and
 * 404 when it is not. The v1 `/check-by-addresses` this used to call was removed from
 * sourcify.dev: it 404s for every address on every chain, which this function swallowed as
 * "not verified", so /verify could not succeed on either product.
 *
 * `fields=compilation` adds `compilation.compilerVersion` (e.g. "0.4.18+commit.9cf6e910").
 * That is the ONLY trustworthy compiler version for a verified contract: callers must store
 * it, never a value the HTTP client supplied.
 *
 * `abi` and `sources` are asked for too: without them a verified contract was saved with neither,
 * so the address page's Code and Read views never filled. Each is null when Sourcify's answer is
 * not usable or is over MAX_STORED_BYTES (verify takes any Sourcify-verified address, so an outsider
 * chooses what gets stored); the contract stays verified either way.
 */
export async function checkSourcify(address: string, chainId: number): Promise<{
  verified: boolean
  match?: 'full' | 'partial'
  source?: string
  /** Sourcify's compiler version for the verified contract; null when it reports none. */
  compilerVersion?: string | null
  abi?: unknown[] | null
  /** The source files, one as it is, several each under a `// File: <path>` line; null when none is usable. */
  sourceCode?: string | null
  /** The compiled contract's name, the part of compilation.fullyQualifiedName after its last colon; null when absent. */
  contractName?: string | null
}> {
  // The address goes into the request path, so nothing but an address reaches it, whatever a
  // future caller forgot to check: `../` would walk to another endpoint on sourcify.dev.
  if (!isHexAddress(address) || !Number.isSafeInteger(chainId)) return { verified: false }
  try {
    const response = await axios.get(`${SOURCIFY_BASE}/v2/contract/${chainId}/${address}`, {
      params: { fields: 'compilation,abi,sources' },
      timeout: 5000,
      maxContentLength: MAX_RESPONSE_BYTES,
      // 404 is Sourcify's answer for "not verified"; anything else non-200 is a real failure.
      validateStatus: (status) => status === 200 || status === 404,
    })
    if (response.status !== 200) return { verified: false }

    const match = response.data?.match
    const reported = response.data?.compilation?.compilerVersion
    const compilerVersion = typeof reported === 'string' && reported !== '' ? reported : null
    const abi = readAbi(response.data?.abi)
    const fqn = response.data?.compilation?.fullyQualifiedName
    const sourceCode = readSources(response.data?.sources, typeof fqn === 'string' ? fqn.slice(0, fqn.lastIndexOf(':')) : null)
    const contractName = readContractName(fqn)
    if (match === 'exact_match') return { verified: true, match: 'full', source: 'full', compilerVersion, abi, sourceCode, contractName }
    if (match === 'match') return { verified: true, match: 'partial', source: 'partial', compilerVersion, abi, sourceCode, contractName }
    return { verified: false }
  } catch (e) {
    swallow('verify/sourcify', e)
    return { verified: false }
  }
}

const MAX_STORED_BYTES = 1_000_000
/** Sourcify's whole answer, decompressed. Uniswap V3's factory, with 390 files, is about 2 MB. */
const MAX_RESPONSE_BYTES = 5_000_000

/** `contracts/Token.sol:Token` → `Token`. A Solidity or Vyper identifier, or null: an outsider picks what Sourcify holds. */
export function readContractName(fqn: unknown): string | null {
  if (typeof fqn !== 'string') return null
  const name = fqn.slice(fqn.lastIndexOf(':') + 1)
  return /^[A-Za-z_$][A-Za-z0-9_$]{0,255}$/.test(name) ? name : null
}

function readAbi(abi: unknown): unknown[] | null {
  if (!Array.isArray(abi)) return null
  return JSON.stringify(abi).length > MAX_STORED_BYTES ? null : abi
}

/** @param mainPath the compiled contract's own file (from compilation.fullyQualifiedName), kept alone when all are too big. */
function readSources(sources: unknown, mainPath: string | null): string | null {
  if (typeof sources !== 'object' || sources === null) return null
  const files = Object.entries(sources as Record<string, { content?: unknown }>)
    .filter((e): e is [string, { content: string }] => typeof e[1]?.content === 'string')
    // The contract's own file first: the page shows only the start of the source.
    .sort(([a], [b]) => Number(b === mainPath) - Number(a === mainPath))
  if (files.length === 0) return null
  const join = (fs: typeof files) => fs.map(([path, f]) => `// File: ${path}\n${f.content}`).join('\n\n')
  const code = files.length === 1 ? files[0][1].content : join(files)
  if (code.length <= MAX_STORED_BYTES) return code
  const main = files.filter(([path]) => path === mainPath)
  return main.length === 1 && join(main).length <= MAX_STORED_BYTES ? join(main) : null
}

export async function triggerSourcifyVerification(
  address: string,
  chain: VerifierChain,
): Promise<{ success: boolean; verifyMatch?: 'exact' | 'partial'; compilerVersion?: string | null; abi?: unknown[] | null; sourceCode?: string | null; contractName?: string | null; error?: string }> {
  // POST to Sourcify is complex (requires source files), so for our purposes:
  // Just check if already verified and return the status
  const result = await checkSourcify(address, chain.chainId)
  if (result.verified) {
    return { success: true, verifyMatch: result.match === 'full' ? 'exact' : 'partial', compilerVersion: result.compilerVersion ?? null, abi: result.abi ?? null, sourceCode: result.sourceCode ?? null, contractName: result.contractName ?? null }
  }
  return {
    success: false,
    error: `Contract source not found on Sourcify for ${chain.name} (chain ID ${chain.chainId}). Upload source files to sourcify.dev first.`,
  }
}
