import { AbiCoder, id as keccak256id } from 'ethers'
import type { NormalizedLog } from './receipts'

const abi = AbiCoder.defaultAbiCoder()

const TRANSFER_TOPIC = keccak256id('Transfer(address,address,uint256)')
const TRANSFER_SINGLE_TOPIC = keccak256id('TransferSingle(address,address,address,uint256,uint256)')
const TRANSFER_BATCH_TOPIC = keccak256id('TransferBatch(address,address,address,uint256[],uint256[])')

export type DecodedTransfer = {
  tokenType: 'BEP20' | 'BEP721' | 'BEP1155'
  from: string
  to: string
  value: bigint
  tokenId: bigint | null
}

export function isTransferTopic(topic0: string | undefined): boolean {
  return topic0 === TRANSFER_TOPIC || topic0 === TRANSFER_SINGLE_TOPIC || topic0 === TRANSFER_BATCH_TOPIC
}

/**
 * The token transfers a log records: one, except a TransferBatch, which records one per token id. Empty when the log
 * records none we store, or is malformed.
 *
 * A row of token_transfers is keyed (tx_hash, log_index, token_id): ETH's unique index and the wallet-watch cursor
 * both rely on it. The standard does not forbid repeating an id within one batch, so repeats merge into one transfer
 * of their summed value.
 */
export function decodeTransferLog(log: NormalizedLog): DecodedTransfer[] {
  try {
    const [topic0, t1, t2, t3] = log.topics
    const addr = (topic: string) => '0x' + topic.slice(26)
    if (topic0 === TRANSFER_TOPIC && log.topics.length === 3) {
      return [{ tokenType: 'BEP20', from: addr(t1), to: addr(t2), value: abi.decode(['uint256'], log.data)[0] as bigint, tokenId: null }]
    }
    if (topic0 === TRANSFER_TOPIC && log.topics.length === 4) {
      return [{ tokenType: 'BEP721', from: addr(t1), to: addr(t2), value: 1n, tokenId: BigInt(t3) }]
    }
    if (topic0 === TRANSFER_SINGLE_TOPIC) {
      const [tokenId, value] = abi.decode(['uint256', 'uint256'], log.data) as unknown as [bigint, bigint]
      return [{ tokenType: 'BEP1155', from: addr(t2), to: addr(t3), value, tokenId }]
    }
    if (topic0 === TRANSFER_BATCH_TOPIC) {
      const [ids, values] = abi.decode(['uint256[]', 'uint256[]'], log.data) as unknown as [bigint[], bigint[]]
      if (ids.length !== values.length) return []
      const byId = new Map<bigint, bigint>()
      ids.forEach((tokenId, i) => byId.set(tokenId, (byId.get(tokenId) ?? 0n) + values[i]))
      return [...byId].map(([tokenId, value]) => ({ tokenType: 'BEP1155', from: addr(t2), to: addr(t3), value, tokenId }))
    }
    return []
  } catch {
    return []
  }
}
