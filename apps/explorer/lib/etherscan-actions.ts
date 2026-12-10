/**
 * The actions GET /api answers (lib/etherscan-api.ts), by module, spelled as Etherscan spells them.
 * No imports on purpose: the docs quote this list, and the handler module would bring ethers with it.
 * etherscan-api.test.ts fails on an action listed here that the handler refuses.
 */
export const ETHERSCAN_ACTIONS: Record<string, string[]> = {
  account: ['balance', 'txlist', 'tokentx'],
  contract: ['getabi', 'getsourcecode'],
  transaction: ['gettxreceiptstatus'],
  proxy: [
    'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getTransactionByHash', 'eth_getTransactionReceipt',
    'eth_getTransactionCount', 'eth_getCode', 'eth_call', 'eth_gasPrice',
  ],
}
