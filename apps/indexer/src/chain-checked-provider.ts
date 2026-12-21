import { JsonRpcProvider, type JsonRpcApiProviderOptions, type JsonRpcPayload, type JsonRpcResult, type Network } from 'ethers'

/** The endpoint answered eth_chainId with another chain. Permanent for this provider. */
export class WrongChainError extends Error {
  constructor(readonly reported: bigint, readonly expected: bigint) {
    super(`RPC endpoint reports chain ${reported}, expected ${expected}; refusing to use it`)
    this.name = 'WrongChainError'
  }
}

/**
 * A JsonRpcProvider that asks the endpoint for its chain ID once, before its first
 * request, and refuses every request if the answer is not the configured chain.
 *
 * `staticNetwork` (needed for throughput, see index.ts) makes ethers trust the
 * configured network without ever sending eth_chainId, so a pool entry pointed at
 * another chain was indexed as if it were this one. Failing its requests makes the
 * existing failover treat it like a dead endpoint. A failed or unparseable answer
 * is not cached: the next request asks again, and nothing else is sent until
 * the endpoint's answer matches.
 */
export class ChainCheckedProvider extends JsonRpcProvider {
  #expected: bigint
  #verified: Promise<void> | null = null

  constructor(url: string, network: Network, options?: JsonRpcApiProviderOptions) {
    super(url, network, options)
    this.#expected = network.chainId
  }

  override async _send(payload: JsonRpcPayload | Array<JsonRpcPayload>): Promise<Array<JsonRpcResult>> {
    this.#verified ??= this.#verify().catch(err => {
      if (!(err instanceof WrongChainError)) this.#verified = null
      throw err
    })
    await this.#verified
    return super._send(payload)
  }

  async #verify(): Promise<void> {
    const [resp] = await super._send({ method: 'eth_chainId', params: [], id: 0, jsonrpc: '2.0' })
    const result: unknown = resp?.result
    if (typeof result !== 'string' || !/^0x[0-9a-f]+$/i.test(result)) {
      throw new Error('RPC endpoint gave no usable eth_chainId answer')
    }
    const reported = BigInt(result)
    if (reported !== this.#expected) throw new WrongChainError(reported, this.#expected)
  }
}
