/**
 * GET /api?module=…&action=… : the Etherscan-compatible subset. Clients written for Etherscan read
 * these bodies with no knowledge of this explorer, so the envelope and field names are pinned here.
 */
import { describe, expect, it, vi } from 'vitest'
import { ETHERSCAN_ACTIONS } from '@/lib/etherscan-actions'
import { handleEtherscan, type EtherscanDeps, type TxRow, type TransferRow } from '@/lib/etherscan-api'

const A = '0x' + 'aB'.repeat(20)
const a = A.toLowerCase()
const H = '0x' + 'cD'.repeat(32)

// The real returned shape: transactions.value is numeric(78,18) and carries a decimal tail.
const tx: TxRow = {
  hash: '0x' + '11'.repeat(32), blockNumber: 900, blockHash: '0x' + '22'.repeat(32), fromAddress: a,
  toAddress: '0x' + '33'.repeat(20), value: '5000000000000000000.000000000000000000', gas: 21000n,
  gasPrice: '1000000000', gasUsed: 21000n, input: '0x', status: true, methodId: null, txIndex: 7, nonce: 4,
  timestamp: new Date('2026-12-01T00:00:10Z'), bodyPruned: false,
}
const transfer: TransferRow = {
  txHash: '0x' + '44'.repeat(32), blockNumber: 901, blockHash: '0x' + '55'.repeat(32), fromAddress: a,
  toAddress: '0x' + '66'.repeat(20), tokenAddress: '0x' + '77'.repeat(20), value: '1500000',
  timestamp: new Date('2026-12-01T00:00:20Z'), tokenName: 'Tether USD', tokenSymbol: 'USDT', tokenDecimals: 6,
  tx: { txIndex: 3, nonce: 9, gas: 60000n, gasPrice: '2000000000', gasUsed: 45000n, methodId: '0xa9059cbb' },
}

function deps(over: Partial<EtherscanDeps> = {}): EtherscanDeps {
  return {
    chainId: 56,
    rpc: vi.fn(async () => { throw new Error('rpc reached') }),
    txs: vi.fn(async () => [tx]),
    transfers: vi.fn(async () => [transfer]),
    contract: vi.fn(async () => null),
    cutoffBlock: vi.fn(async () => 500),
    tip: vi.fn(async () => 1000),
    ...over,
  }
}

const call = async (query: string, d: EtherscanDeps = deps()) => {
  const res = await handleEtherscan(new URLSearchParams(query), d)
  return { status: res.status, body: await res.json() }
}

describe('dispatch', () => {
  it('refuses another chain\'s chainid, and takes this chain\'s', async () => {
    const d = deps()
    const { body } = await call(`module=account&action=txlist&address=${A}&chainid=1`, d)
    expect(body).toEqual({ status: '0', message: 'NOTOK', result: 'Error! chainid 56 is the only chain served here' })
    expect(d.txs).not.toHaveBeenCalled()
    expect((await call(`module=account&action=txlist&address=${A}&chainid=56`, d)).body.status).toBe('1')
  })

  it.each(['', 'module=account', 'module=nope&action=balance', 'module=account&action=nope', 'module=proxy&action=eth_sendRawTransaction'])(
    'answers %j in Etherscan\'s error envelope, without touching the node or the index',
    async (query) => {
      const d = deps()
      const { status, body } = await call(query, d)
      expect(status).toBe(200)
      expect(body).toEqual({ status: '0', message: 'NOTOK', result: 'Error! Missing Or invalid Module name or Action name' })
      expect(d.rpc).not.toHaveBeenCalled()
      expect(d.txs).not.toHaveBeenCalled()
    },
  )

  it('answers every advertised action: none falls through to the unknown-action error', async () => {
    for (const [moduleName, actions] of Object.entries(ETHERSCAN_ACTIONS)) {
      for (const action of actions) {
        const { body } = await call(`module=${moduleName}&action=${action}`, deps({ rpc: vi.fn(async () => '0x1') }))
        expect(JSON.stringify(body), `${moduleName}.${action}`).not.toContain('invalid Module name')
      }
    }
  })

  it('matches module and action names in any letter case', async () => {
    const d = deps({ rpc: vi.fn(async () => '0x10') })
    expect((await call(`MODULE=x&module=Account&action=BALANCE&address=${A}`, d)).body.result).toBe('16')
  })
})

describe('module=account', () => {
  it('balance reads the node and answers in wei as a decimal string', async () => {
    const d = deps({ rpc: vi.fn(async () => '0xde0b6b3a7640000') })
    const { body } = await call(`module=account&action=balance&address=${A}&tag=latest&apikey=YourApiKeyToken`, d)
    expect(body).toEqual({ status: '1', message: 'OK', result: '1000000000000000000' })
    expect(d.rpc).toHaveBeenCalledWith({ method: 'getBalance', address: a, blockTag: 'latest' })
  })

  it.each(['', '&address=0x123', `&address=${A}00`])('refuses a bad address (%j) before any read', async (q) => {
    for (const action of ['balance', 'txlist', 'tokentx']) {
      const d = deps()
      const { body } = await call(`module=account&action=${action}${q}`, d)
      expect(body).toEqual({ status: '0', message: 'NOTOK', result: 'Error! Invalid address format' })
      expect(d.rpc).not.toHaveBeenCalled()
      expect(d.txs).not.toHaveBeenCalled()
      expect(d.transfers).not.toHaveBeenCalled()
    }
  })

  it('txlist maps an index row to Etherscan\'s fields', async () => {
    const { body } = await call(`module=account&action=txlist&address=${A}`)
    expect(body.status).toBe('1')
    expect(body.message).toBe('OK')
    expect(body.result).toEqual([{
      blockNumber: '900', timeStamp: '1796083210', hash: tx.hash, nonce: '4', blockHash: tx.blockHash,
      transactionIndex: '7', from: a, to: tx.toAddress, value: '5000000000000000000', gas: '21000',
      gasPrice: '1000000000', isError: '0', txreceipt_status: '1', input: '0x', inputTruncated: false,
      contractAddress: '', gasUsed: '21000', confirmations: '100', methodId: '0x',
    }])
  })

  it('txlist marks a failed transaction, and derives a creation\'s contract address', async () => {
    const created = { ...tx, toAddress: null, status: false, fromAddress: '0x6ac7ea33f8831ea9dcc53393aaa88b25a785dbf0', nonce: 0 }
    const { body } = await call(`module=account&action=txlist&address=${A}`, deps({ txs: vi.fn(async () => [created]) }))
    expect(body.result[0]).toMatchObject({
      to: '', isError: '1', txreceipt_status: '0',
      // ethers' documented CREATE example for this sender at nonce 0.
      contractAddress: '0xcd234a471b72ba2f1ccf0a70fcaba648a5eecd8d',
    })
  })

  it('txlist flags an input the index holds only part of', async () => {
    const long = { ...tx, input: '0x' + 'ab'.repeat(249), methodId: '0xabababab' }
    const pruned = { ...tx, bodyPruned: true }
    const { body } = await call(`module=account&action=txlist&address=${A}`, deps({ txs: vi.fn(async () => [long, pruned]) }))
    expect(body.result.map((r: { inputTruncated: boolean }) => r.inputTruncated)).toEqual([true, true])
    expect(body.result[0].methodId).toBe('0xabababab')
  })

  it('txlist leaves confirmations out when the tip is unknown', async () => {
    const { body } = await call(`module=account&action=txlist&address=${A}`, deps({ tip: vi.fn(async () => null) }))
    expect(body.result[0]).not.toHaveProperty('confirmations')
  })

  it('txlist passes the block range, order and page to the index, newest first when asked', async () => {
    const d = deps()
    await call(`module=account&action=txlist&address=${A}&startblock=600&endblock=700&page=3&offset=50&sort=desc`, d)
    expect(d.txs).toHaveBeenCalledWith(a, { blockFrom: 600, blockTo: 700 }, { order: 'desc', limit: 50, offset: 100 })
  })

  it('txlist defaults to oldest first over every block, as Etherscan does', async () => {
    const d = deps()
    await call(`module=account&action=txlist&address=${A}&startblock=0&endblock=99999999`, d)
    expect(d.txs).toHaveBeenCalledWith(a, { blockFrom: undefined, blockTo: undefined }, { order: 'asc', limit: 1000, offset: 0 })
  })

  it('honors an endblock above 99,999,999: BNB Chain is past that block', async () => {
    const d = deps()
    await call(`module=account&action=txlist&address=${A}&endblock=138000000`, d)
    expect(d.txs).toHaveBeenCalledWith(a, { blockFrom: undefined, blockTo: 138_000_000 }, expect.anything())
  })

  it('says where the index starts, and whether the asked range reaches below it', async () => {
    expect((await call(`module=account&action=txlist&address=${A}`)).body).toMatchObject({ indexedFromBlock: 500, startBlockIndexed: false })
    expect((await call(`module=account&action=txlist&address=${A}&startblock=500`)).body).toMatchObject({ indexedFromBlock: 500, startBlockIndexed: true })
    expect((await call(`module=account&action=tokentx&address=${A}&startblock=499`)).body).toMatchObject({ indexedFromBlock: 500, startBlockIndexed: false })
    // No published cutoff: unknown, never "complete".
    const unknown = deps({ cutoffBlock: vi.fn(async () => null) })
    expect((await call(`module=account&action=txlist&address=${A}`, unknown)).body).toMatchObject({ indexedFromBlock: null, startBlockIndexed: null })
  })

  it('answers an empty list the way Etherscan does', async () => {
    const d = deps({ txs: vi.fn(async () => []), transfers: vi.fn(async () => []) })
    expect((await call(`module=account&action=txlist&address=${A}`, d)).body).toMatchObject({ status: '0', message: 'No transactions found', result: [] })
    expect((await call(`module=account&action=tokentx&address=${A}`, d)).body).toMatchObject({ status: '0', message: 'No transactions found', result: [] })
  })

  it.each([
    ['page=0', 'Error! Invalid page or offset'],
    ['offset=abc', 'Error! Invalid page or offset'],
    ['offset=1001', 'Error! offset must be 1000 or less; page through larger results'],
    ['page=11&offset=1000', 'Result window is too large, PageNo x Offset size must be less than or equal to 10000'],
    ['startblock=-1', 'Error! Invalid block number'],
    ['endblock=1e3', 'Error! Invalid block number'],
    ['sort=up', 'Error! Invalid sort'],
  ])('refuses %j rather than answering with a different page than asked', async (q, result) => {
    const d = deps()
    const { body } = await call(`module=account&action=txlist&address=${A}&${q}`, d)
    expect(body).toEqual({ status: '0', message: 'NOTOK', result })
    expect(d.txs).not.toHaveBeenCalled()
  })

  it('tokentx maps a transfer row, and filters by contractaddress', async () => {
    const d = deps()
    const { body } = await call(`module=account&action=tokentx&address=${A}&contractaddress=0x${'77'.repeat(20)}`, d)
    expect(d.transfers).toHaveBeenCalledWith(a, '0x' + '77'.repeat(20), { blockFrom: undefined, blockTo: undefined }, { order: 'asc', limit: 1000, offset: 0 })
    expect(body.result).toEqual([{
      blockNumber: '901', timeStamp: '1796083220', hash: transfer.txHash, nonce: '9', blockHash: transfer.blockHash, from: a,
      contractAddress: transfer.tokenAddress, to: transfer.toAddress, value: '1500000', tokenName: 'Tether USD',
      tokenSymbol: 'USDT', tokenDecimal: '6', transactionIndex: '3', gas: '60000', gasPrice: '2000000000',
      gasUsed: '45000', methodId: '0xa9059cbb', input: 'deprecated', confirmations: '99',
    }])
  })

  it('tokentx leaves the transaction fields out when the index no longer holds the transaction', async () => {
    const { body } = await call(`module=account&action=tokentx&address=${A}`, deps({ transfers: vi.fn(async () => [{ ...transfer, tx: null }]) }))
    for (const field of ['nonce', 'transactionIndex', 'gas', 'gasPrice', 'gasUsed', 'methodId']) expect(body.result[0]).not.toHaveProperty(field)
  })

  it('balance refuses a tag other than latest: it would answer the latest balance for another block', async () => {
    const d = deps()
    const { body } = await call(`module=account&action=balance&address=${A}&tag=0x10`, d)
    expect(body).toEqual({ status: '0', message: 'NOTOK', result: 'Error! Only tag=latest is supported' })
    expect(d.rpc).not.toHaveBeenCalled()
  })

  it('tokentx leaves token metadata out when the index has none, never a made-up 18 decimals', async () => {
    const bare = { ...transfer, tokenName: null, tokenSymbol: null, tokenDecimals: null }
    const { body } = await call(`module=account&action=tokentx&address=${A}`, deps({ transfers: vi.fn(async () => [bare]) }))
    expect(body.result[0]).not.toHaveProperty('tokenDecimal')
    expect(body.result[0]).not.toHaveProperty('tokenSymbol')
  })

  it('tokentx with contractaddress and no address lists every transfer of that token, as Etherscan does', async () => {
    const d = deps()
    const { body } = await call(`module=account&action=tokentx&contractaddress=0x${'77'.repeat(20)}&sort=desc`, d)
    expect(d.transfers).toHaveBeenCalledWith(undefined, '0x' + '77'.repeat(20), { blockFrom: undefined, blockTo: undefined }, { order: 'desc', limit: 1000, offset: 0 })
    expect(body.status).toBe('1')
  })

  it.each([
    ['neither address nor contractaddress', ''],
    ['a bad address beside a good contractaddress', `&address=0x1&contractaddress=0x${'77'.repeat(20)}`],
  ])('tokentx refuses %s', async (_label, q) => {
    const d = deps()
    const { body } = await call(`module=account&action=tokentx${q}`, d)
    expect(body.result).toBe('Error! Invalid address format')
    expect(d.transfers).not.toHaveBeenCalled()
  })

  it('tokentx refuses a bad contractaddress', async () => {
    const { body } = await call(`module=account&action=tokentx&address=${A}&contractaddress=0x1`)
    expect(body.result).toBe('Error! Invalid contract address format')
  })

  it('a failed index read is a 503 in the envelope, not an empty list', async () => {
    const { status, body } = await call(`module=account&action=txlist&address=${A}`, deps({ txs: vi.fn(async () => { throw new Error('boom') }) }))
    expect(status).toBe(503)
    expect(body).toEqual({ status: '0', message: 'NOTOK', result: 'Error! Temporarily unavailable, retry shortly' })
  })
})

describe('module=contract', () => {
  const verified = { verified: true, abi: [{ type: 'function', name: 'f' }], sourceCode: 'contract C {}', compilerVersion: 'v0.8.20', license: 'MIT', contractName: 'C' }

  it('getabi answers the ABI as a JSON string', async () => {
    const { body } = await call(`module=contract&action=getabi&address=${A}`, deps({ contract: vi.fn(async () => verified) }))
    expect(body).toEqual({ status: '1', message: 'OK', result: '[{"type":"function","name":"f"}]' })
  })

  it('getabi passes through an ABI the table holds as a JSON string already', async () => {
    const d = deps({ contract: vi.fn(async () => ({ ...verified, abi: '[{"type":"function","name":"f"}]' })) })
    expect((await call(`module=contract&action=getabi&address=${A}`, d)).body.result).toBe('[{"type":"function","name":"f"}]')
  })

  it('getabi says so when the contract is not verified here', async () => {
    for (const row of [null, { ...verified, verified: false, abi: null }]) {
      const { body } = await call(`module=contract&action=getabi&address=${A}`, deps({ contract: vi.fn(async () => row) }))
      expect(body).toEqual({ status: '0', message: 'NOTOK', result: 'Contract source code not verified' })
    }
  })

  it('a verified contract stored without its ABI is not called unverified', async () => {
    const d = deps({ contract: vi.fn(async () => ({ ...verified, abi: null })) })
    const text = 'Contract source code verified, but this explorer does not hold its ABI'
    expect((await call(`module=contract&action=getabi&address=${A}`, d)).body).toEqual({ status: '0', message: 'NOTOK', result: text })
    expect((await call(`module=contract&action=getsourcecode&address=${A}`, d)).body.result[0]).toMatchObject({ SourceCode: 'contract C {}', ABI: text })
  })

  it('getsourcecode answers one entry with the fields the registry holds', async () => {
    const { body } = await call(`module=contract&action=getsourcecode&address=${A}`, deps({ contract: vi.fn(async () => verified) }))
    expect(body).toEqual({ status: '1', message: 'OK', result: [{
      SourceCode: 'contract C {}', ContractName: 'C', ABI: '[{"type":"function","name":"f"}]', CompilerVersion: 'v0.8.20', LicenseType: 'MIT',
    }] })
  })

  it('getsourcecode leaves ContractName out for a contract verified before names were stored, never an empty one', async () => {
    const { body } = await call(`module=contract&action=getsourcecode&address=${A}`, deps({ contract: vi.fn(async () => ({ ...verified, contractName: null })) }))
    expect(body.result[0]).not.toHaveProperty('ContractName')
    expect(body.result[0]).toMatchObject({ SourceCode: 'contract C {}' })
  })

  it('getsourcecode answers an unverified contract as Etherscan does', async () => {
    const { body } = await call(`module=contract&action=getsourcecode&address=${A}`)
    expect(body).toEqual({ status: '1', message: 'OK', result: [{
      SourceCode: '', ContractName: '', ABI: 'Contract source code not verified', CompilerVersion: '', LicenseType: '',
    }] })
  })
})

describe('module=transaction', () => {
  it.each([['0x1', '1'], ['0x0', '0']])('gettxreceiptstatus reads receipt status %s', async (raw, status) => {
    const d = deps({ rpc: vi.fn(async () => ({ status: raw })) })
    const { body } = await call(`module=transaction&action=gettxreceiptstatus&txhash=${H}`, d)
    expect(body).toEqual({ status: '1', message: 'OK', result: { status } })
    expect(d.rpc).toHaveBeenCalledWith({ method: 'getTransactionReceipt', hash: H.toLowerCase() })
  })

  it('gettxreceiptstatus answers an empty status when the node has no receipt', async () => {
    const { body } = await call(`module=transaction&action=gettxreceiptstatus&txhash=${H}`, deps({ rpc: vi.fn(async () => null) }))
    expect(body.result).toEqual({ status: '' })
  })

  it('refuses a bad hash before asking the node', async () => {
    const d = deps()
    const { body } = await call('module=transaction&action=gettxreceiptstatus&txhash=0x12', d)
    expect(body.result).toBe('Error! Invalid transaction hash format')
    expect(d.rpc).not.toHaveBeenCalled()
  })
})

describe('module=proxy', () => {
  it.each<[string, object]>([
    ['eth_blockNumber', { method: 'getBlockNumber' }],
    ['eth_gasPrice', { method: 'getGasPrice' }],
    ['eth_getBlockByNumber&tag=0x10&boolean=false', { method: 'getBlock', blockTag: '0x10', includeTransactions: false }],
    ['eth_getBlockByNumber', { method: 'getBlock', blockTag: 'latest', includeTransactions: false }],
    [`eth_getTransactionByHash&txhash=${H}`, { method: 'getTransaction', hash: H.toLowerCase() }],
    [`eth_getTransactionReceipt&txhash=${H}`, { method: 'getTransactionReceipt', hash: H.toLowerCase() }],
    [`eth_getTransactionCount&address=${A}&tag=pending`, { method: 'getTransactionCount', address: a, blockTag: 'pending' }],
    [`eth_getCode&address=${A}`, { method: 'getCode', address: a, blockTag: 'latest' }],
    [`eth_call&to=${A}&data=0x70a08231&tag=latest`, { method: 'call', transaction: { to: a, data: '0x70a08231' }, blockTag: 'latest' }],
  ])('%s asks the node and wraps its raw answer in a JSON-RPC envelope', async (query, request) => {
    const answer = { anything: 'the node said' }
    const d = deps({ rpc: vi.fn(async () => answer) })
    const { status, body } = await call(`module=proxy&action=${query}`, d)
    expect(d.rpc).toHaveBeenCalledWith(request)
    expect(status).toBe(200)
    expect(body).toEqual({ jsonrpc: '2.0', id: 1, result: answer })
  })

  it.each([
    'eth_getBlockByNumber&tag=12',
    'eth_getBlockByNumber&tag=0x' + 'f'.repeat(17),
    'eth_getBlockByNumber&boolean=yes',
    'eth_getBlockByNumber&boolean=true',
    `eth_call&to=${A}&data=0x&from=${A}`,
    `eth_call&to=${A}&data=0x&value=0x1`,
    `eth_call&to=${A}&data=0x&gas=0x5208`,
    `eth_call&to=${A}&data=0x&gasPrice=0x1`,
    'eth_blockNumber&chainid=1',
    'eth_getTransactionByHash&txhash=0x12',
    'eth_getCode&address=nope',
    'eth_call&to=nope&data=0x',
    `eth_call&to=${A}&data=zz`,
    `eth_call&to=${A}&data=0x123`,
    `eth_call&to=${A}&data=0x${'00'.repeat(10_241)}`,
  ])('refuses %j with a JSON-RPC invalid-params error, before asking the node', async (query) => {
    const d = deps()
    const { status, body } = await call(`module=proxy&action=${query}`, d)
    expect(status).toBe(200)
    expect(body).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32602 } })
    expect(d.rpc).not.toHaveBeenCalled()
  })

  it('reports a reverted eth_call as the node would, with its data', async () => {
    const revert = Object.assign(new Error('execution reverted'), { code: 'CALL_EXCEPTION', data: '0x08c379a0' })
    const { status, body } = await call(`module=proxy&action=eth_call&to=${A}&data=0x`, deps({ rpc: vi.fn(async () => { throw revert }) }))
    expect(status).toBe(200)
    expect(body).toEqual({ jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted', data: '0x08c379a0' } })
  })

  it('a throttled node is not a revert: ethers reports both as CALL_EXCEPTION', async () => {
    const throttled = Object.assign(new Error('missing revert data'), { code: 'CALL_EXCEPTION', info: { error: { code: -32005, message: 'limit exceeded' } } })
    const { status, body } = await call(`module=proxy&action=eth_call&to=${A}&data=0x`, deps({ rpc: vi.fn(async () => { throw throttled }) }))
    expect(status).toBe(503)
    expect(body.error).toEqual({ code: -32000, message: 'Temporarily unavailable, retry shortly' })
  })

  it('answers a node failure with a 503 and nothing of the error, which can carry a keyed RPC URL', async () => {
    const boom = new Error('server error info={"requestUrl":"https://rpc.example/v1/SECRETKEY"}')
    for (const query of ['module=proxy&action=eth_blockNumber', `module=account&action=balance&address=${A}`]) {
      const res = await handleEtherscan(new URLSearchParams(query), deps({ rpc: vi.fn(async () => { throw boom }) }))
      expect(res.status).toBe(503)
      expect(res.headers.get('retry-after')).toBe('30')
      expect(await res.text()).not.toContain('SECRETKEY')
    }
  })
})
