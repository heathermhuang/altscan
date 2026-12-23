import { chainConfig } from '@/lib/chain'
import { BreadcrumbJsonLd } from '@/components/seo/Breadcrumbs'
import { AdReserve } from '@/components/ads/AdReserve'
import { Badge } from '@/components/ui/Badge'
import { CodeBlock } from '@/components/ui/CodeBlock'
import type { Metadata } from 'next'
import { ETHERSCAN_MAX_OFFSET, ETHERSCAN_MAX_WINDOW, IP_REQUESTS_PER_MINUTE, KEY_REQUESTS_PER_MINUTE, LIST_DEFAULT_LIMIT, LIST_MAX_LIMIT, QUERY_DEFAULT_LIMIT, QUERY_MAX_LIMIT, QUERY_MAX_OFFSET, VERIFY_REQUESTS_PER_MINUTE } from '@/lib/api-limits'
import { ETHERSCAN_ACTIONS } from '@/lib/etherscan-actions'
import { KEY_REQUEST_TITLE } from '@/lib/key-request'
import { WATCH_MAX_ADDRESSES } from '@/lib/watch-addresses'

export const revalidate = false

export const metadata: Metadata = {
  title: `API Documentation`,
  description: `${chainConfig.brandDomain} REST API documentation. Query blocks, transactions, tokens, and addresses on ${chainConfig.name} programmatically.`,
  alternates: { canonical: '/api-docs' },
}

type Param = {
  name: string
  type: string
  required?: boolean
  description: string
}

type Endpoint = {
  method: 'GET' | 'POST' | 'DELETE'
  path: string
  description: string
  params?: Param[]
  exampleResponse: string
}

const endpoints: Endpoint[] = [
  {
    method: 'GET',
    path: '/api/v1/stats',
    description: 'Returns high-level network statistics including the latest block number, total transaction count, total token count, and average gas price.',
    params: [],
    exampleResponse: JSON.stringify(
      {
        latestBlock: 42000000,
        totalTransactions: 1500000,
        totalTokens: 3200,
        avgGasPrice: '5000000000',
      },
      null,
      2
    ),
  },
  {
    method: 'GET',
    path: '/api/v1/blocks',
    description: 'Returns a paginated list of blocks ordered by block number descending.',
    params: [
      { name: 'page', type: 'number', description: 'Page number, starting from 1 (default: 1). Lists reach the newest 10,000 records; a page that starts beyond them answers 400.' },
      { name: 'limit', type: 'number', description: `Number of results per page (default: ${LIST_DEFAULT_LIMIT}, max: ${LIST_MAX_LIMIT})` },
    ],
    exampleResponse: JSON.stringify(
      {
        blocks: [
          {
            number: 42000000,
            hash: '0xabc123...',
            timestamp: '2024-01-01T00:00:00Z',
            miner: '0xdef456...',
            txCount: 120,
            gasUsed: '8000000',
            gasLimit: '10000000',
          },
        ],
        total: 42000000,
      },
      null,
      2
    ),
  },
  {
    method: 'GET',
    path: '/api/v1/transactions',
    description: 'Returns a paginated list of recent transactions, ordered by block number and transaction index, descending.',
    params: [
      { name: 'page', type: 'number', description: 'Page number, starting from 1 (default: 1). Lists reach the newest 10,000 records; a page that starts beyond them answers 400.' },
      { name: 'limit', type: 'number', description: `Number of results per page (default: ${LIST_DEFAULT_LIMIT}, max: ${LIST_MAX_LIMIT})` },
    ],
    exampleResponse: JSON.stringify(
      {
        transactions: [
          {
            hash: '0x123abc...',
            blockNumber: 42000000,
            fromAddress: '0xaaa...',
            toAddress: '0xbbb...',
            value: '1000000000000000000',
            gasPrice: '5000000000',
            gasUsed: '21000',
            status: true,
            timestamp: '2024-01-01T00:00:00Z',
          },
        ],
        total: 1500000,
      },
      null,
      2
    ),
  },
  {
    method: 'GET',
    path: '/api/v1/tokens',
    description:
      'Returns a paginated list of BEP20/BEP721/BEP1155 tokens tracked by the indexer (on Ethereum, BEP20 means ERC-20, BEP721 ERC-721, BEP1155 ERC-1155), ordered by indexed holder count, highest first. ' +
      'holderCount is a frozen snapshot of the holders the indexer saw, lower than the real holder count. ' +
      'total is a planner estimate of all indexed token rows and ignores the type filter.',
    params: [
      { name: 'page', type: 'number', description: 'Page number, starting from 1 (default: 1). Lists reach the newest 10,000 records; a page that starts beyond them answers 400.' },
      { name: 'limit', type: 'number', description: `Number of results per page (default: ${LIST_DEFAULT_LIMIT}, max: ${LIST_MAX_LIMIT})` },
      { name: 'type', type: 'string', description: 'Filter by token standard: BEP20, BEP721 or BEP1155. Other values are ignored.' },
    ],
    exampleResponse: JSON.stringify(
      {
        tokens: [
          {
            address: '0xccc...',
            name: 'Example Token',
            symbol: 'EXT',
            decimals: 18,
            type: 'BEP20',
            totalSupply: '1000000000000000000000000',
            holderCount: 12500,
          },
        ],
        total: 3200,
      },
      null,
      2
    ),
  },
  {
    method: 'GET',
    path: '/api/v1/addresses/:address',
    description:
      'Returns an address\u2019s most recent transactions and token transfers, whether it is a contract, how much of its history the index holds, and its live balances. ' +
      'isContractKnown is false only when contract status could not be determined at all \u2014 the code lookup failed AND the address is not in the verification registry. Treat isContract as unknown, not false, in that case. ' +
      'The index keeps only a few days of history, starting at indexedFrom. historyComplete false means the address has older activity the index no longer holds: empty lists then mean nothing recent, not no activity. ' +
      'true means retention has not cut its lists short (judged from its transactions); null means it cannot be told. ' +
      'nativeBalance (wei) and trackedTokenBalances (the chain\u2019s major stablecoins and wrapped native token only, raw units) are read live from the chain; null means the read failed, not an empty wallet.',
    params: [
      { name: 'address', type: 'string', required: true, description: 'The Ethereum/BNB address (0x-prefixed, 42 chars). Case-insensitive.' },
    ],
    exampleResponse: JSON.stringify(
      {
        transactions: [
          {
            hash: '0xabc...',
            blockNumber: 41234567,
            fromAddress: '0xddd...',
            toAddress: '0xeee...',
            value: '5000000000000000000',
            gasUsed: '21000',
            status: true,
            timestamp: '2024-01-01T00:00:00Z',
            bodyPruned: false,
          },
        ],
        tokenTransfers: [],
        isContract: false,
        isContractKnown: true,
        historyComplete: false,
        indexedFrom: '2024-01-01T00:00:00.000Z',
        nativeBalance: '1250000000000000000',
        trackedTokenBalances: [
          { tokenAddress: '0xfff...', symbol: 'USDT', decimals: 18, balance: '0' },
        ],
      },
      null,
      2
    ),
  },
  {
    method: 'POST',
    path: '/api/v1/verify',
    description:
      `Checks whether a contract is verified on Sourcify for ${chainConfig.name} (chain ID ${chainConfig.chainId}) and, if it is, marks it verified here. ` +
      'This endpoint does not accept source code: verify the contract on sourcify.dev first, then call this with its address. ' +
      'The compiler version recorded is the one Sourcify reports. ' +
      'verifyMatch is "exact", or "partial" when the code matches but comments and names may differ from the original. ' +
      `It is meant for the verification form on ${chainConfig.domain}: the request must carry an Origin or Referer from that site, otherwise it answers 403. ` +
      `Other errors: 400 for invalid JSON or an invalid address, 429 over the separate ${VERIFY_REQUESTS_PER_MINUTE} requests/minute per-IP budget.`,
    params: [
      { name: 'address', type: 'string', required: true, description: 'Contract address to verify (0x-prefixed, 42 chars)' },
      { name: 'compilerVersion', type: 'string', required: false, description: 'Accepted for compatibility but ignored: the compiler version recorded for a verified contract is the one Sourcify reports, never a value from the request.' },
    ],
    exampleResponse: [
      '// 200 \u2014 Sourcify has the contract',
      JSON.stringify({ success: true, match: 'sourcify', verifyMatch: 'exact' }, null, 2),
      '',
      '// 200 \u2014 verified, but saving it to the explorer database failed',
      JSON.stringify({ success: true, match: 'sourcify', verifyMatch: 'exact', warning: 'Verified but failed to save to local DB' }, null, 2),
      '',
      '// 422 \u2014 Sourcify has no verified source for this address on this chain',
      JSON.stringify(
        {
          success: false,
          error: `Contract source not found on Sourcify for ${chainConfig.name} (chain ID ${chainConfig.chainId}). Upload source files to sourcify.dev first.`,
        },
        null,
        2
      ),
    ].join('\n'),
  },
  {
    method: 'POST',
    path: '/api/v1/contracts/:address/call',
    description: 'Call a read-only (view/pure) function on a verified contract using its ABI. Returns the result with BigInt values serialized as strings.',
    params: [
      { name: 'address', type: 'string', required: true, description: 'Contract address (must be verified with ABI)' },
      { name: 'functionName', type: 'string', required: true, description: 'Name of the view/pure function to call' },
      { name: 'args', type: 'array', required: false, description: 'Array of arguments to pass to the function' },
    ],
    exampleResponse: JSON.stringify(
      { result: '1000000000000000000' },
      null,
      2
    ),
  },
  {
    method: 'GET',
    path: '/api/v1/webhooks',
    description: 'List all webhooks registered to an owner address.',
    params: [
      { name: 'owner', type: 'string', required: true, description: 'Owner address (0x-prefixed)' },
    ],
    exampleResponse: JSON.stringify(
      {
        webhooks: [
          {
            id: 1,
            url: 'https://your-app.com/webhook',
            watchAddress: '0xabc...',
            eventTypes: ['tx'],
            active: true,
            createdAt: '2024-01-01T00:00:00Z',
            lastTriggeredAt: null,
            failCount: 0,
          },
        ],
      },
      null,
      2
    ),
  },
  {
    method: 'POST',
    path: '/api/v1/webhooks',
    description: `Register a new webhook. Returns a one-time secret for verifying incoming webhook signatures (HMAC-SHA256, keyed with sha256(secret) in hex). ${chainConfig.brandName} will POST events to your URL with an X-BNBScan-Signature header. Delivery is best-effort: one POST per block with matching transactions, sent at most once, before the block is final, and not withdrawn if a reorg drops it. The payload's blockHash names the exact block: if the chain has a different hash at that blockNumber later, the block was replaced.`,
    params: [
      { name: 'ownerAddress', type: 'string', required: true, description: 'Your address (0x-prefixed)' },
      { name: 'url', type: 'string', required: true, description: 'Your HTTPS endpoint to receive events, up to 2048 characters' },
      { name: 'watchAddress', type: 'string', required: false, description: 'Address to watch for events' },
      { name: 'eventTypes', type: 'string[]', required: false, description: 'Event types (default: ["tx"]). Only "tx" events are delivered, so the list must include "tx" (400 otherwise). Any other value, such as "token_transfer" or "new_block", is not stored and is returned in ignoredEventTypes.' },
    ],
    exampleResponse: JSON.stringify(
      {
        id: 1,
        secret: 'abc123...',
        eventTypes: ['tx'],
        ignoredEventTypes: [],
        message: 'Webhook created. Keep the secret — it will not be shown again.',
      },
      null,
      2
    ),
  },
  {
    method: 'POST',
    path: '/api/v1/webhooks/{id}/rotate',
    description: 'Give a webhook a new secret (requires X-API-Key belonging to ownerAddress). The new secret is returned once, and deliveries are signed with it from then on, so the old secret stops verifying immediately. Rotate if you think an old secret may have been exposed.',
    params: [
      { name: 'id', type: 'number', required: true, description: 'Webhook id (path)' },
      { name: 'ownerAddress', type: 'string', required: true, description: 'Your address (0x-prefixed, query string)' },
    ],
    exampleResponse: JSON.stringify(
      { id: 1, secret: 'def456...', message: 'Secret rotated. Keep it: it will not be shown again. Deliveries are signed with the new secret from now on.' },
      null,
      2
    ),
  },
  ...(chainConfig.features.hasWalletWatch ? ([
  {
    method: 'POST',
    path: '/api/v1/watch/addresses',
    description: `Add addresses to your watchlist (requires X-API-Key belonging to owner). At most ${WATCH_MAX_ADDRESSES} per owner; adding an address you already watch does nothing.`,
    params: [
      { name: 'owner', type: 'string', required: true, description: 'Your address (0x-prefixed); your API key must belong to it' },
      { name: 'addresses', type: 'string[]', required: true, description: 'Addresses to watch (0x-prefixed)' },
      { name: 'label', type: 'string', required: false, description: 'Up to 64 characters, stored with each new address' },
    ],
    exampleResponse: JSON.stringify({ added: 2, total: 5 }, null, 2),
  },
  {
    method: 'GET',
    path: '/api/v1/watch/addresses',
    description: 'List your watched addresses (requires X-API-Key belonging to owner).',
    params: [{ name: 'owner', type: 'string', required: true, description: 'Your address (0x-prefixed)' }],
    exampleResponse: JSON.stringify({ addresses: [{ address: '0xabc...', label: 'hot wallet', createdAt: '2026-11-15T00:00:00Z' }] }, null, 2),
  },
  {
    method: 'DELETE',
    path: '/api/v1/watch/addresses/{address}',
    description: 'Stop watching one address (requires X-API-Key belonging to owner). 404 if it was not watched.',
    params: [{ name: 'owner', type: 'string', required: true, description: 'Your address (0x-prefixed), as a query parameter' }],
    exampleResponse: JSON.stringify({ removed: '0xabc...' }, null, 2),
  },
  {
    method: 'GET',
    path: '/api/v1/watch/events',
    description: `Live wallet events: every native ${chainConfig.currency} and token transfer sent or received by your watched addresses since your last call, up to the start of the retained window (at least the last 24 hours; each response's oldestAvailableBlock gives the exact start). Call without a cursor to start at the newest block, then pass back the cursor from each response; polling every 3 seconds is plenty. A cursor older than the window answers 410 with oldestAvailableBlock, so you know events were missed. If a reorg replaced the cursor's block, the feed restarts a few blocks earlier and sets rewound: true; deduplicate on (type, txHash, logIndex or txIndex, tokenId, watched), since a native event's txIndex can equal a token event's logIndex and one ERC-1155 batch log carries a token event per token id. Native value moved by contract calls (internal transactions) is not included. One call scans at most about 1,200 blocks, so a client that has fallen behind catches up over several calls. The feed answers 503 with Retry-After when it is busy or not yet available.`,
    params: [
      { name: 'owner', type: 'string', required: true, description: 'Your address (0x-prefixed)' },
      { name: 'cursor', type: 'string', required: false, description: 'The cursor from the previous response' },
      { name: 'limit', type: 'number', required: false, description: 'Events per page (default 100, max 500)' },
    ],
    exampleResponse: JSON.stringify({
      events: [{
        type: 'token', direction: 'in', watched: '0xabc...', blockNumber: 12345678, blockHash: '0x...',
        timestamp: '2026-11-15T03:00:00.000Z', txHash: '0x...', logIndex: 4, tokenId: null, from: '0x...', to: '0xabc...',
        value: '1500000000000000000', token: { address: '0x55d3...', symbol: 'USDT', decimals: 18 },
      }],
      cursor: 'eyJ...', tip: 12345690, oldestAvailableBlock: 12150000, rewound: false,
    }, null, 2),
  },
  ] satisfies Endpoint[]) : []),
  {
    method: 'GET',
    path: '/api/v1/keys',
    description: 'List API keys for an owner address. Key hashes are never returned — only the prefix for identification.',
    params: [
      { name: 'owner', type: 'string', required: true, description: 'Owner address (0x-prefixed)' },
    ],
    exampleResponse: JSON.stringify(
      {
        keys: [
          {
            id: 1,
            keyPrefix: 'bnbs_abc123',
            label: 'My App',
            requestsPerMinute: 100,
            totalRequests: 5420,
            createdAt: '2024-01-01T00:00:00Z',
            lastUsedAt: '2024-01-10T12:00:00Z',
            active: true,
          },
        ],
      },
      null,
      2
    ),
  },
  {
    method: 'POST',
    path: '/api/v1/keys',
    description: 'Generate a new API key linked to your address. The full key is shown once — save it immediately. Use the X-API-Key header to authenticate requests.',
    params: [
      { name: 'ownerAddress', type: 'string', required: true, description: 'Your address (0x-prefixed)' },
      { name: 'signature', type: 'string', required: true, description: `Wallet signature (personal_sign) of "${KEY_REQUEST_TITLE}\\nAddress: <ownerAddress, lowercase>\\nTimestamp: <timestamp>"` },
      { name: 'timestamp', type: 'number', required: true, description: 'Unix time in milliseconds, within 5 minutes of the server clock' },
      { name: 'label', type: 'string', required: false, description: 'Human-readable label for this key, up to 255 characters' },
    ],
    exampleResponse: JSON.stringify(
      {
        id: 1,
        key: 'bnbs_abc123...',
        keyPrefix: 'bnbs_abc123',
        message: 'API key created. Save it now — the full key will not be shown again.',
      },
      null,
      2
    ),
  },
  {
    method: 'DELETE',
    path: '/api/v1/keys/:id',
    description:
      'Revoke an API key. Requires an active key of the same owner in X-API-Key (a key can revoke itself). ' +
      'The key is deleted: it stops authenticating at once, leaves GET /api/v1/keys, and frees its place under the 10-key limit per address. ' +
      'Answers 404 when the owner has no key with that id (including one already revoked), 401 or 403 when X-API-Key is missing, invalid, or belongs to another address.',
    params: [
      { name: 'id', type: 'number', required: true, description: 'The key\u2019s id, from POST /api/v1/keys or GET /api/v1/keys (path parameter)' },
      { name: 'owner', type: 'string', required: true, description: 'Owner address of the key (0x-prefixed), as a query parameter' },
    ],
    exampleResponse: JSON.stringify({ revoked: 1 }, null, 2),
  },
  {
    method: 'GET',
    path: '/api',
    description:
      'Etherscan-compatible endpoint: Etherscan\u2019s parameter names and response envelope, so a tool written for Etherscan can point at this explorer. ' +
      `Supported: ${Object.entries(ETHERSCAN_ACTIONS).map(([m, a]) => `${m} (${a.join(', ')})`).join('; ')}. ` +
      'proxy, balance and gettxreceiptstatus read the node. txlist and tokentx read the index, which keeps recent blocks only: indexedFromBlock says where it starts, and startBlockIndexed: false means the asked block range starts below it, so older rows may exist. ' +
      'Fields the index does not hold are left out (cumulativeGasUsed, functionName); inputTruncated: true marks calldata the index holds only the start of. ' +
      'GET only. A parameter that would change the answer and is not supported is refused, not ignored: balance takes tag=latest only, eth_call takes to, data and tag (no from, value or gas), eth_getBlockByNumber answers transaction hashes (boolean=false), and a chainid other than this chain\u2019s is refused. An endblock of 99999999 means no upper bound. ' +
      'apikey is accepted and ignored: requests share the keyless per-IP limit. Any other module or action answers status "0".',
    params: [
      { name: 'module', type: 'string', required: true, description: `One of: ${Object.keys(ETHERSCAN_ACTIONS).join(', ')}` },
      { name: 'action', type: 'string', required: true, description: 'An action of that module, e.g. txlist' },
      { name: 'address', type: 'string', required: false, description: 'account and contract actions, eth_getCode, eth_getTransactionCount: the address (0x-prefixed). tokentx takes address, contractaddress or both' },
      { name: 'startblock, endblock', type: 'number', required: false, description: 'txlist, tokentx: block range (default: every indexed block)' },
      { name: 'page, offset', type: 'number', required: false, description: `txlist, tokentx: 1-based page and rows per page (default: 1 and ${ETHERSCAN_MAX_OFFSET}; an offset above ${ETHERSCAN_MAX_OFFSET}, or a page that ends past row ${ETHERSCAN_MAX_WINDOW}, is refused)` },
      { name: 'sort', type: 'string', required: false, description: 'txlist, tokentx: "asc" (default) or "desc"' },
      { name: 'contractaddress', type: 'string', required: false, description: 'tokentx: only this token; without address, every indexed transfer of it' },
      { name: 'txhash', type: 'string', required: false, description: 'gettxreceiptstatus, eth_getTransactionByHash, eth_getTransactionReceipt' },
      { name: 'tag, boolean, to, data', type: 'string', required: false, description: 'proxy actions, as Etherscan takes them (tag defaults to latest; boolean must be false)' },
      { name: 'chainid', type: 'number', required: false, description: 'Optional; must be this chain\u2019s id when sent' },
    ],
    exampleResponse: JSON.stringify(
      {
        status: '1',
        message: 'OK',
        result: [
          {
            blockNumber: '42000000',
            timeStamp: '1700000000',
            hash: '0x123...',
            from: '0xaaa...',
            to: '0xbbb...',
            value: '1000000000000000000',
            isError: '0',
          },
        ],
        indexedFromBlock: 41800000,
        startBlockIndexed: false,
      },
      null,
      2
    ),
  },
  {
    method: 'POST',
    path: '/api/v1/query',
    description: 'Flexible query endpoint for fetching any entity with filters, ordering, and pagination. Supports: transactions, blocks, tokens, token_transfers, dex_trades.',
    params: [
      { name: 'entity', type: 'string', required: true, description: 'One of: transactions, blocks, tokens, token_transfers, dex_trades' },
      { name: 'filter', type: 'object', required: false, description: 'transactions: one of address, from or to, with an optional blockNumber or blockFrom/blockTo. token_transfers: one of address, from, to or tokenAddress, with an optional blockFrom/blockTo. blocks and dex_trades: blockFrom/blockTo. tokens: none. Block numbers are non-negative integers; any other field, or two of address/from/to/tokenAddress at once, is a 400' },
      { name: 'orderBy', type: 'string', required: false, description: '"asc" or "desc" (default: "desc")' },
      { name: 'limit', type: 'number', required: false, description: `Number of results (default: ${QUERY_DEFAULT_LIMIT}, max: ${QUERY_MAX_LIMIT})` },
      { name: 'offset', type: 'number', required: false, description: `Pagination offset (default: 0, max: ${QUERY_MAX_OFFSET})` },
    ],
    exampleResponse: JSON.stringify(
      {
        entity: 'transactions',
        count: 25,
        data: [
          {
            hash: '0x123...',
            blockNumber: 42000000,
            fromAddress: '0xaaa...',
            toAddress: '0xbbb...',
            value: '1000000000000000000',
          },
        ],
      },
      null,
      2
    ),
  },
]

export default function ApiDocsPage() {
  return (
    <div className="max-w-7xl mx-auto px-4 py-8 *:max-w-5xl">
      <BreadcrumbJsonLd items={[{ name: 'API Documentation' }]} />
      <div className="mb-8">
        <p className="k">{'// '}api</p>
        <h1 className="mt-2 text-[clamp(26px,3.4vw,40px)] font-bold leading-[1.05] tracking-[-0.03em] text-ink">API Reference</h1>
        <p className="mt-2 text-ink2">
          {chainConfig.brandName} provides a public REST API for accessing {chainConfig.name} block explorer data.
          All endpoints return JSON. Base URL:{' '}
          <code className="rounded-[4px] bg-hair2 px-1.5 py-0.5 font-mono text-sm text-ink">
            https://{chainConfig.domain}
          </code>
        </p>
        <div className="mt-4 rounded-xl border border-hair border-l-[3px] border-l-acc bg-card px-4 py-3 text-sm text-ink2">
          <strong className="text-ink">Rate Limiting:</strong> API requests are limited to {IP_REQUESTS_PER_MINUTE} requests per minute per IP address.{' '}
          <code className="font-mono text-ink">POST /api/v1/verify</code> has its own separate budget of {VERIFY_REQUESTS_PER_MINUTE} requests per minute per IP address. On the endpoints that take a key (query, keys, webhooks, contract call), a request with a valid{' '}
          <code className="font-mono text-ink">X-API-Key</code> counts against that key&apos;s own limit, {KEY_REQUESTS_PER_MINUTE} requests per minute, instead of the IP&apos;s. Over a limit the API answers 429.
        </div>
      </div>

      <AdReserve
        context="api_docs"
        placement="api_docs_intro"
        variant="compact"
        className="mb-8"
      />

      <div className="space-y-6">
        {endpoints.map((ep) => (
          <EndpointCard key={`${ep.method} ${ep.path}`} endpoint={ep} />
        ))}
      </div>
    </div>
  )
}

function EndpointCard({ endpoint }: { endpoint: Endpoint }) {
  return (
    <div className="overflow-hidden rounded-xl border border-hair bg-card">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3 border-b border-hair px-5 py-4">
        <Badge variant={endpoint.method === 'GET' ? 'success' : 'pending'}>{endpoint.method}</Badge>
        <h2 className="min-w-0">
          <code className="break-all font-mono text-sm font-semibold text-ink">{endpoint.path}</code>
        </h2>
      </div>

      {/* Body */}
      <div className="space-y-4 px-5 py-4">
        <p className="text-sm text-ink2">{endpoint.description}</p>

        {endpoint.params && endpoint.params.length > 0 && (
          <div>
            <h3 className="k mb-2">Parameters</h3>
            <div
              tabIndex={0}
              role="region"
              aria-label={`Parameters for ${endpoint.method} ${endpoint.path}`}
              className="dt-x fade-r overflow-x-auto rounded-lg border border-hair"
            >
            <table className="dt min-w-[36rem]">
              <caption className="sr-only">Parameters for {endpoint.method} {endpoint.path}</caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Type</th>
                  <th scope="col">Required</th>
                  <th scope="col">Description</th>
                </tr>
              </thead>
              <tbody>
                {endpoint.params.map((p) => (
                  <tr key={p.name}>
                    <td className="text-ink">{p.name}</td>
                    <td className="text-mut">{p.type}</td>
                    <td>
                      {p.required ? (
                        <span className="font-medium text-warn">Yes</span>
                      ) : (
                        <span className="text-mut">No</span>
                      )}
                    </td>
                    <td className="font-sans text-ink2">{p.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}

        <details className="group">
          <summary className="flex cursor-pointer list-none select-none items-center gap-1 text-sm font-medium text-acc-ink hover:underline">
            <span className="group-open:rotate-90 transition-transform inline-block">▶</span>
            Example Response
          </summary>
          <div className="mt-2">
            <CodeBlock label={`Example response for ${endpoint.method} ${endpoint.path}`}>{endpoint.exampleResponse}</CodeBlock>
          </div>
        </details>
      </div>
    </div>
  )
}
