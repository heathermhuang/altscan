import { AbiCoder, id } from 'ethers'
import { describe, expect, it } from 'vitest'
import { decodeTransferLog, isTransferTopic } from './transfer-log'

const abi = AbiCoder.defaultAbiCoder()
const word = (addr: string) => '0x' + addr.slice(2).padStart(64, '0')
const OP = '0x1111111111111111111111111111111111111111'
const FROM = '0x2222222222222222222222222222222222222222'
const TO = '0x3333333333333333333333333333333333333333'
const SINGLE = id('TransferSingle(address,address,address,uint256,uint256)')
const BATCH = id('TransferBatch(address,address,address,uint256[],uint256[])')
const batchLog = (ids: bigint[], values: bigint[]) => ({
  address: '0xAbC0000000000000000000000000000000000001', index: 7, data: abi.encode(['uint256[]', 'uint256[]'], [ids, values]),
  topics: [BATCH, word(OP), word(FROM), word(TO)],
})

describe('decodeTransferLog', () => {
  it('reads a BEP-20 Transfer', () => {
    expect(decodeTransferLog({ address: '0xT', index: 0, data: abi.encode(['uint256'], [5n]), topics: [id('Transfer(address,address,uint256)'), word(FROM), word(TO)] }))
      .toEqual([{ tokenType: 'BEP20', from: FROM, to: TO, value: 5n, tokenId: null }])
  })

  it('reads a TransferSingle', () => {
    expect(decodeTransferLog({ address: '0xT', index: 0, data: abi.encode(['uint256', 'uint256'], [9n, 3n]), topics: [SINGLE, word(OP), word(FROM), word(TO)] }))
      .toEqual([{ tokenType: 'BEP1155', from: FROM, to: TO, value: 3n, tokenId: 9n }])
  })

  // safeBatchTransferFrom emits TransferBatch even for one id: 33 of the last 34 on Ethereum carried one item
  // (2026-12-08), and the indexer dropped all of them, so those NFT moves never reached anyone's history.
  it('reads a one-item TransferBatch as that one transfer', () => {
    expect(isTransferTopic(BATCH)).toBe(true)
    expect(decodeTransferLog(batchLog([42n], [2n]))).toEqual([{ tokenType: 'BEP1155', from: FROM, to: TO, value: 2n, tokenId: 42n }])
  })

  it('reads a TransferBatch of several items as one transfer per token id', () => {
    expect(decodeTransferLog(batchLog([1n, 2n], [1n, 3n]))).toEqual([
      { tokenType: 'BEP1155', from: FROM, to: TO, value: 1n, tokenId: 1n },
      { tokenType: 'BEP1155', from: FROM, to: TO, value: 3n, tokenId: 2n },
    ])
  })

  // A row is keyed (tx_hash, log_index, token_id): ETH's unique index and the wallet-watch cursor both rely on it.
  // The standard does not forbid repeating an id within a batch, so repeats are merged into one row with the sum.
  it('merges a token id repeated within one batch', () => {
    expect(decodeTransferLog(batchLog([5n, 6n, 5n], [1n, 1n, 2n]))).toEqual([
      { tokenType: 'BEP1155', from: FROM, to: TO, value: 3n, tokenId: 5n },
      { tokenType: 'BEP1155', from: FROM, to: TO, value: 1n, tokenId: 6n },
    ])
  })

  it('leaves out a malformed TransferBatch', () => {
    expect(decodeTransferLog(batchLog([1n], [1n, 2n]))).toEqual([])
    expect(decodeTransferLog(batchLog([], []))).toEqual([])
    expect(decodeTransferLog({ ...batchLog([1n], [1n]), data: '0x1234' })).toEqual([])
  })

  it('leaves out an unrelated log', () => {
    expect(isTransferTopic(id('Approval(address,address,uint256)'))).toBe(false)
    expect(decodeTransferLog({ address: '0xT', index: 0, data: '0x', topics: [id('Approval(address,address,uint256)')] })).toEqual([])
  })
})
