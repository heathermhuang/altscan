/** The chains this codebase ships. Declared here rather than as
 *  `keyof typeof CHAINS` so `ChainConfig.key` can be typed with it — deriving it
 *  from CHAINS, whose values are annotated `ChainConfig`, is circular. */
export type ChainKey = 'bnb' | 'eth'

export type ChainTheme = {
  /** Tailwind bg class for header/buttons, e.g. "bg-yellow-400" */
  headerBg: string
  /** Tailwind text color for header, e.g. "text-black" */
  headerText: string
  /** Tailwind text class for links/highlights, e.g. "text-yellow-600" */
  linkText: string
  /** Tailwind text class for hover, e.g. "hover:text-yellow-700" */
  linkHover: string
  /** Tailwind border class, e.g. "border-yellow-400" */
  border: string
  /** Tailwind focus-ring class, e.g. "focus:ring-yellow-500" */
  focusRing: string
  /** Tailwind active nav bg, e.g. "bg-black/15" */
  activeNav: string
  /** Hex color for favicon/og images */
  primaryHex: string
  /** Solid background for the generated OpenGraph image. */
  ogBackground: string
  /** Foreground that reads against `ogBackground`. */
  ogForeground: string
  /** Button bg (search, submit), e.g. "bg-black" */
  buttonBg: string
  /** Button text color, e.g. "text-yellow-400" */
  buttonText: string
  /** Search input border, e.g. "border-yellow-200" */
  searchBorder: string
  /** Search input focus ring, e.g. "focus:ring-yellow-500" */
  searchFocusRing: string
  /** Footer accent link color, e.g. "text-yellow-400" */
  footerAccent: string
  /** Network switcher hover bg in header, e.g. "bg-black/25" */
  switcherHoverBg: string
  /** Network switcher border in header, e.g. "border-black/15" */
  switcherBorder: string
  /** Stat subtext color for positive change, e.g. "text-green-600" */
  positiveChange: string
  /** Stat subtext color for negative change, e.g. "text-red-500" */
  negativeChange: string
  /** Ledger Tape accent, hex: fills, rules, swatches (CSS var `--acc`) */
  accentHex: string
  /** Accent for links and text on a light surface, hex (`--acc-ink`) */
  accentInk: string
  /** Accent tint for tile tracks and active backgrounds, hex (`--acc-t`) */
  accentTint: string
  /** Text/marks drawn on an `accentHex` fill, hex (`--acc-on`) */
  accentOn: string
  /** `accentHex` on the dark scheme (prefers-color-scheme: dark), hex (`--acc-d`) */
  accentHexDark: string
  /** `accentInk` on the dark scheme: links and text on a dark surface, hex (`--acc-ink-d`) */
  accentInkDark: string
  /** `accentTint` on the dark scheme: tile tracks and active backgrounds, hex (`--acc-t-d`) */
  accentTintDark: string
  /** Text/marks drawn on an `accentHexDark` fill, hex (`--acc-on-d`) */
  accentOnDark: string
}

export type ChainFeatures = {
  /** Has a validator page (BNB) */
  hasValidators: boolean
  /** Has a staking page (ETH) */
  hasStaking: boolean
  /** Has DEX analytics */
  hasDex: boolean
  /** Supports ENS name resolution */
  hasEns: boolean
  /** Uses EIP-1559 base fee + priority fee */
  hasEip1559: boolean
  /**
   * Serves wallet watch (/api/v1/watch/*). The feed reads only up to the async token-transfer
   * writer's durable watermark (indexer_cursor.transfers_durable_block). ETH's indexer runs the
   * inline writer, which publishes none, so its feed tip would never advance. Turning this on
   * for ETH needs ASYNC_TT_WRITER on eth-indexer, or a watermark on the inline path.
   */
  hasWalletWatch: boolean
}

/** Historical-data provider for established chains (spec §3.5). null = no
 *  provider: the chain serves local-index data only (fine for a new chain —
 *  it indexes forward from launch and never needs deep backfill). */
export type DataProviderConfig = {
  kind: 'moralis'
  /** Moralis chain identifier (hex chain id), e.g. "0x38" */
  moralisChain: string
  /** Lazy provider backfill (Track A4b). Absent or false = provider-live
   *  passthrough only (A4a behavior). true = the indexer worker caches deep
   *  history into the immortal `backfill_*` tables and the explorer serves
   *  `live head ∪ cached tail`.
   *
   *  Absent MUST behave exactly like false: a new chain that never sets this
   *  field must not silently opt into provider spend. Read it as
   *  `provider?.backfill?.enabled === true`, never as a truthiness check on
   *  the `backfill` object itself. */
  backfill?: { enabled: boolean }
}

/** One token the Whale Tracker watches. */
export type WhaleToken = {
  /** Contract address, lowercase — `token_transfers.token_address` is stored lowercase. */
  address: string
  symbol: string
  decimals: number
  /** Minimum transfer size in the token's base units, as a decimal string.
   *  A string, not a bigint, because ChainConfig is JSON-serialised in places. */
  minValue: string
  /** This token's arm of the predicate of the ONE combined `token_transfers`
   *  whale partial index per chain (`tt_whale_idx`, ensure-schema.ts: an OR of
   *  per-token `(token_address = '<address>' AND value > <indexFloor>)` arms), in
   *  base units as a decimal string: 100x `minValue`, i.e. $100k for the
   *  stablecoins, 100 WBNB, 50 WETH.
   *
   *  The index holds only transfers above it, so write overhead is limited to
   *  whale-size rows. Two things must render it as the SAME LITERAL: the index
   *  predicate, and any value-ordered query that wants the index — Postgres only
   *  uses a partial index when it can prove the query implies the predicate, and
   *  a bound parameter cannot prove it (see `WhaleConfig.nativeIndexFloorWei`).
   *  A query threshold below this floor would silently truncate at it.
   *  Pinned to `100n * BigInt(minValue)` by a test. */
  indexFloor: string
}

/** Whale Tracker thresholds and tracked tokens. */
export type WhaleConfig = {
  /** Predicate of the partial index that serves the native query, in wei as a
   *  decimal string.
   *
   *  Two things depend on this literal and must not drift from it:
   *  the `WHERE value > …` of `tx_whale_value_idx` in ensure-schema.ts, and a
   *  redundant literal of the same value in the query. The redundancy is
   *  load-bearing: drizzle binds the threshold as a parameter, postgres-js
   *  prepares statements, and a GENERIC plan cannot prove `$1 >= floor`, so
   *  without a matching literal the planner discards the partial index and
   *  falls back to a sequential scan. Verified on PG16 with
   *  `plan_cache_mode = force_generic_plan`: parameter alone => Parallel Seq
   *  Scan over 52,744 buffers; parameter plus literal => Index Scan, 27 buffers.
   *
   *  `nativeMinWei` must never fall below this, or the query silently truncates
   *  at the floor instead of the configured threshold. Pinned by a test. */
  nativeIndexFloorWei: string
  /** Minimum native transfer in wei, as a decimal string.
   *
   *  This is a PERFORMANCE floor, not an editorial one. The query is
   *  `ORDER BY value DESC LIMIT 25`, so raising it is invisible to users as long
   *  as it stays below the 25th-largest transfer in the narrowest window the UI
   *  offers (1 hour). Measured on prod 2026-08-27 over every complete hour the
   *  chains retain (BNB 53h, ETH 97h), the lowest 25th-largest was 41.06 BNB and
   *  61.56 ETH, and no hour held fewer than 25 qualifying transfers. The values
   *  below sit ~2x under those floors.
   *
   *  Raise this only against a fresh measurement — a value above the floor starts
   *  silently truncating the 1h view. */
  nativeMinWei: string
  /** The wrapped native token (WBNB/WETH), tracked at the native threshold. */
  wrapped: WhaleToken
  /** Stablecoins tracked alongside it. */
  stablecoins: WhaleToken[]
}

export type ChainConfig = {
  /** Chain key for env var resolution */
  key: ChainKey
  /** EVM chain ID */
  chainId: number
  /** Full chain name, e.g. "BNB Chain" */
  name: string
  /** Short currency ticker, e.g. "BNB" */
  currency: string
  /** Product brand name, e.g. "BNBScan" */
  brandName: string
  /** Full product domain name, e.g. "BNBScan.com" */
  brandDomain: string
  /** Tagline shown in header/footer */
  tagline: string
  /** Primary domain */
  domain: string
  /** Average block time in seconds */
  blockTime: number
  /** Confirmation depth K — only the last K blocks are considered mutable (the
   *  reorg window). Fork search and rollback are bounded to K (spec invariant 4).
   *  BSC: Maxwell-era fast-finality reorgs observed up to ~10-12 → 15 with margin.
   *  ETH: PoS single-slot reorgs are 1-2 → 3 with margin. */
  reorgDepth: number
  /** CoinGecko coin ID for price fetch */
  coingeckoId: string
  /** Fallback circulating supply for the native coin, used to derive market cap as
   *  price × supply when the market-cap APIs fail (they're unreliable from datacenter
   *  IPs, but the Binance price is not). Self-refined at runtime from any successful cap
   *  fetch (impliedSupply = reportedCap / price), so this is only the seed estimate —
   *  a few % drift from quarterly burns is fine. */
  nativeCirculatingSupply: number
  /** Env var name for RPC URL */
  rpcEnvVar: string
  /** Env var name for DB URL */
  dbEnvVar: string
  /** Default RPC URL fallback */
  defaultRpcUrl: string
  /** Default start block for indexer */
  defaultStartBlock: number
  /** Poll interval in ms (matches block time) */
  pollMs: number
  /** Peer explorer URL for network switcher */
  peerUrl: string
  /** Peer dev URL for local development */
  peerDevUrl: string
  /** External block explorer domain for "View on X" links */
  externalExplorer: string
  /** External block explorer base URL */
  externalExplorerUrl: string
  /** Disclaimer text for footer — not affiliated with */
  notAffiliatedWith: string
  /** Historical-data provider config; null = forward-only chain, no provider */
  provider: DataProviderConfig | null
  /** CoinGecko asset-platform id for /coins/{platform}/contract lookups, e.g. "binance-smart-chain" */
  coingeckoPlatform: string
  /** DexScreener chainId filter for the /tokens endpoint, e.g. "bsc" */
  dexscreenerChain: string
  /** Native-coin identifiers at the three market-data sources. These existed only
   *  as `key === 'bnb' ? … : …` ternaries repeated across three pages, so any chain
   *  that was not 'bnb' silently got Ethereum's prices. */
  market: {
    /** Binance spot symbol, e.g. "BNBUSDT". */
    binanceSymbol: string
    /** CryptoCompare ticker, e.g. "BNB". */
    cryptoCompareSymbol: string
    /** CoinCap asset id, e.g. "binance-coin". */
    coincapId: string
  }
  /** Fungible-token standard label, e.g. "BEP-20". The bare prefix ("BEP"/"ERC")
   *  is derived from this, so there is no second field to keep in sync. */
  tokenStandard: string
  /** DEX names used in page copy and FAQ structured data. */
  dex: {
    /** Best-known AMM, named on its own, e.g. "PancakeSwap". */
    primary: string
    /** How the wider AMM set is described alongside `primary`. */
    others: string
  }
  /** Network-enforced minimum gas price in wei, as a decimal string; '0' = none.
   *  BNB Chain's is 0.05 Gwei; Ethereum has no floor. */
  minGasPriceWei: string
  /** Native balance below which the page offers a gas top-up, in wei as a
   *  decimal string. Chain-specific because it is priced in native units. */
  lowGasBalanceWei: string
  /** Whale Tracker thresholds and tracked tokens. */
  whales: WhaleConfig
  /** Visual theme tokens */
  theme: ChainTheme
  /** Feature flags */
  features: ChainFeatures
}

export const BSC: ChainConfig = {
  key: 'bnb',
  chainId: 56,
  name: 'BNB Chain',
  currency: 'BNB',
  brandName: 'BNBScan',
  brandDomain: 'BNBScan.com',
  tagline: 'The Alternative BNB Chain Explorer',
  domain: 'bnbscan.com',
  blockTime: 0.45, // measured 2026-10-05: ~133 blocks/min over 1k-1M-block windows
  reorgDepth: 15,
  coingeckoId: 'binancecoin',
  nativeCirculatingSupply: 131_300_000, // CoinGecko cap ÷ price, 2026-12-17; self-refines at runtime
  rpcEnvVar: 'BNB_RPC_URL',
  dbEnvVar: 'DATABASE_URL',
  defaultRpcUrl: 'https://bsc-dataseed1.binance.org/',
  defaultStartBlock: 38000000,
  pollMs: 3_000,
  peerUrl: 'https://ethscan.io',
  peerDevUrl: 'http://localhost:3001',
  externalExplorer: 'BscScan',
  externalExplorerUrl: 'https://bscscan.com',
  notAffiliatedWith: 'BscScan or Binance',
  provider: { kind: 'moralis', moralisChain: '0x38', backfill: { enabled: false } },
  coingeckoPlatform: 'binance-smart-chain',
  dexscreenerChain: 'bsc',
  market: {
    binanceSymbol: 'BNBUSDT',
    cryptoCompareSymbol: 'BNB',
    coincapId: 'binance-coin',
  },
  tokenStandard: 'BEP-20',
  dex: {
    primary: 'PancakeSwap',
    others: 'PancakeSwap, BiSwap, and other BNB Chain AMMs',
  },
  minGasPriceWei: '50000000', // 0.05 Gwei — measured 2026-10-06: most included txs pay exactly 0.05 Gwei, and eth_gasPrice returns it
  lowGasBalanceWei: '10000000000000000', // 0.01 BNB
  whales: {
    nativeIndexFloorWei: '1000000000000000000', // 1 BNB
    nativeMinWei: '20000000000000000000', // 20 BNB — see the floor note above
    wrapped: {
      address: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',
      symbol: 'WBNB',
      decimals: 18,
      minValue: '1000000000000000000', // 1 WBNB
      indexFloor: '100000000000000000000', // 100 WBNB
    },
    stablecoins: [
      { address: '0x55d398326f99059ff775485246999027b3197955', symbol: 'USDT', decimals: 18, minValue: '1000000000000000000000', indexFloor: '100000000000000000000000' },
      { address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', symbol: 'USDC', decimals: 18, minValue: '1000000000000000000000', indexFloor: '100000000000000000000000' },
    ],
  },
  theme: {
    headerBg: 'bg-yellow-400',
    headerText: 'text-black',
    linkText: 'text-yellow-600',
    linkHover: 'hover:text-yellow-700',
    border: 'border-yellow-400',
    focusRing: 'focus:ring-yellow-500',
    activeNav: 'bg-black/15',
    primaryHex: '#FACC15',
    ogBackground: '#1a1a2e',
    ogForeground: 'black',
    buttonBg: 'bg-black',
    buttonText: 'text-yellow-400',
    searchBorder: 'border-yellow-200',
    searchFocusRing: 'focus:ring-yellow-500',
    footerAccent: 'text-yellow-400',
    switcherHoverBg: 'bg-black/25',
    switcherBorder: 'border-black/15',
    positiveChange: 'text-green-600',
    negativeChange: 'text-red-500',
    accentHex: '#F2C200',
    accentInk: '#7a5c00',
    accentTint: '#F8E9A6',
    accentOn: '#1a1400',
    accentHexDark: '#F2C200',
    accentInkDark: '#f5d76e',
    accentTintDark: '#2a2410',
    accentOnDark: '#1a1400',
  },
  features: {
    hasValidators: true,
    hasStaking: false,
    hasDex: true,
    hasEns: false,
    hasEip1559: false,
    hasWalletWatch: true,
  },
}

export const ETH: ChainConfig = {
  key: 'eth',
  chainId: 1,
  name: 'Ethereum',
  currency: 'ETH',
  brandName: 'EthScan',
  brandDomain: 'EthScan.io',
  tagline: 'The Alternative Ethereum Explorer',
  domain: 'ethscan.io',
  blockTime: 12,
  reorgDepth: 3,
  coingeckoId: 'ethereum',
  nativeCirculatingSupply: 122_200_000, // CoinGecko cap ÷ price, 2026-12-17; self-refines at runtime
  rpcEnvVar: 'ETH_RPC_URL',
  dbEnvVar: 'ETH_DATABASE_URL',
  // eth.llamarpc.com returned HTTP 521 on every request (verified 2026-09-03,
  // including plain eth_blockNumber). publicnode answers eth_getBlockReceipts
  // at depth -- probed at a historical block, not at the tip, because an
  // endpoint can serve the tip and still lack receipts (see AGENTS.md).
  defaultRpcUrl: 'https://ethereum-rpc.publicnode.com',
  defaultStartBlock: 0,
  pollMs: 12_000,
  peerUrl: 'https://bnbscan.com',
  peerDevUrl: 'http://localhost:3000',
  externalExplorer: 'Etherscan',
  externalExplorerUrl: 'https://etherscan.io',
  notAffiliatedWith: 'Etherscan or the Ethereum Foundation',
  provider: { kind: 'moralis', moralisChain: '0x1', backfill: { enabled: false } },
  coingeckoPlatform: 'ethereum',
  dexscreenerChain: 'ethereum',
  market: {
    binanceSymbol: 'ETHUSDT',
    cryptoCompareSymbol: 'ETH',
    coincapId: 'ethereum',
  },
  tokenStandard: 'ERC-20',
  dex: {
    primary: 'Uniswap',
    others: 'Uniswap V2/V3, SushiSwap, and other Ethereum AMMs',
  },
  minGasPriceWei: '0', // Ethereum enforces no minimum
  lowGasBalanceWei: '5000000000000000', // 0.005 ETH
  whales: {
    nativeIndexFloorWei: '500000000000000000', // 0.5 ETH
    nativeMinWei: '25000000000000000000', // 25 ETH — see the floor note above
    wrapped: {
      address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
      symbol: 'WETH',
      decimals: 18,
      minValue: '500000000000000000', // 0.5 WETH
      indexFloor: '50000000000000000000', // 50 WETH
    },
    stablecoins: [
      { address: '0xdac17f958d2ee523a2206206994597c13d831ec7', symbol: 'USDT', decimals: 6, minValue: '1000000000', indexFloor: '100000000000' },
      { address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', symbol: 'USDC', decimals: 6, minValue: '1000000000', indexFloor: '100000000000' },
    ],
  },
  theme: {
    headerBg: 'bg-blue-900',
    headerText: 'text-white',
    linkText: 'text-blue-600',
    linkHover: 'hover:text-blue-700',
    border: 'border-blue-500',
    focusRing: 'focus:ring-blue-500',
    activeNav: 'bg-white/20',
    primaryHex: '#1E3A8A',
    ogBackground: '#0f172a',
    ogForeground: 'white',
    buttonBg: 'bg-blue-700',
    buttonText: 'text-white',
    searchBorder: 'border-blue-200',
    searchFocusRing: 'focus:ring-blue-400',
    footerAccent: 'text-blue-400',
    switcherHoverBg: 'bg-white/25',
    switcherBorder: 'border-white/20',
    positiveChange: 'text-green-600',
    negativeChange: 'text-red-500',
    accentHex: '#1E3A8A',
    accentInk: '#1E3A8A',
    accentTint: '#E4E9F6',
    accentOn: '#ffffff',
    accentHexDark: '#6f8fe8',
    accentInkDark: '#a9bdf5',
    accentTintDark: '#16203d',
    accentOnDark: '#0b0b0f',
  },
  features: {
    hasValidators: false,
    hasStaking: true,
    hasDex: true,
    hasEns: true,
    hasEip1559: true,
    hasWalletWatch: false,
  },
}

/** All supported chains */
export const CHAINS = { bnb: BSC, eth: ETH } as const


/** Get chain config by key */
export function getChainConfig(key?: string): ChainConfig {
  const k = (key ?? process.env.CHAIN ?? 'bnb') as ChainKey
  const config = CHAINS[k]
  if (!config) throw new Error(`Unknown chain: ${k}. Valid: ${Object.keys(CHAINS).join(', ')}`)
  return config
}

/**
 * Whether lazy backfill (Track A4b) is ON, resolving the per-chain config flag
 * against an optional `BACKFILL_ENABLED` env override:
 *
 *   'true' | '1'  → ON  — a no-deploy enable (config flag stays false; env drives)
 *   'false' | '0' → OFF — a no-deploy kill switch ('0' is the historical value,
 *                         kept for back-compat with the earlier explorer/worker gates)
 *   unset / other → the per-chain `provider.backfill.enabled`, read strictly as
 *                   `=== true` so an absent `backfill` object is as safe as false
 *
 * Read this on BOTH A4b gates — the explorer serve path and the indexer worker —
 * so a chain flips on or off (or rolls back) with one env change on its two
 * services: no code deploy, no chain-config edit, symmetric in both directions.
 */
export function isBackfillEnabled(
  config: ChainConfig,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const override = env.BACKFILL_ENABLED
  if (override === 'true' || override === '1') return true
  if (override === 'false' || override === '0') return false
  return config.provider?.backfill?.enabled === true
}

/** Get all theme classes for Tailwind safelist */
export function getAllThemeClasses(): string[] {
  return Object.values(CHAINS).flatMap(c => Object.values(c.theme))
}
