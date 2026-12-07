import { desc } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { DEX_PAGE_SIZE, loadDexTokens, readNativeUsd, type TokenMeta } from '@/lib/dex-page'
import { dexLegend, dexStripTiles, dexSummary, type DexSwap } from '@/lib/dex-size'
import { timeAgo, tokenTextOr, tokenUnit, UNKNOWN_TOKEN } from '@/lib/format'
import { legAmount } from '@/lib/token-units'
import { lookalikeOf } from '@/lib/lookalike'
import { shortHash, shortenAddress, toChecksumAddress } from '@/lib/address-display'
import { getAddressLabel } from '@/lib/known-addresses'
import { chainConfig } from '@/lib/chain'
import { withTimeout } from '@/lib/with-timeout'
import { freshFor } from '@/lib/live-lists'
import type { DexAddress, DexLeg, DexRowView, LiveDex } from '@/components/dex/DexTradesView'

// /dex's strip and trades table in the form components/dex/DexTradesView.tsx draws them. Built here for the page's
// render (from its cached trades) and each /api/dex answer (from a fresh query), so the two cannot format a trade
// differently. The checksums, address labels, symbols and lookalike verdicts stay on the server.

/** A dex_trades row as the page's cache or a fresh query gives it. */
export type DexTradeSource = Omit<DexSwap, 'id'> & {
  id: number
  dex: string
  pairAddress: string
  maker: string
  blockNumber: number
  timestamp: Date | string
}

/** An address as AddressLink draws it in a list: its label, else the short checksummed form, the full one on hover. */
function addressView(address: string): DexAddress {
  const label = getAddressLabel(address)
  return { href: `/address/${address.toLowerCase()}`, text: label ?? shortenAddress(address), title: toChecksumAddress(address), mono: !label }
}

export function liveDexFrom(trades: readonly DexTradeSource[], tokens: readonly TokenMeta[], nativeUsd: number | null, now = Date.now()): LiveDex {
  const meta = new Map(tokens.map(t => [t.address, t]))
  const metaOf = (address: string | null) => meta.get(address?.toLowerCase() ?? '')

  // The indexer stores '???' for a symbol it could not read: that is an unknown token, not a ticker.
  // A token with no metadata row at all keeps its bare amount. A symbol that reads as a URL or handle is an advert
  // (lib/link-in-name), so the leg names that token by its short address; any other is printed as given.
  const symbolText = (address: string | null) => {
    const m = metaOf(address)
    return m === undefined ? '' : tokenTextOr(tokenUnit(m.symbol, address ?? ''), UNKNOWN_TOKEN)
  }

  // A token with no metadata row has UNKNOWN decimals: its leg reads "—", never an amount scaled by a guessed 18
  // (a 6-decimals token's amount would print a trillion times too small). A leg's token passing for a well-known one
  // (lib/lookalike) is badged: its symbol can print as USDT.
  const leg = (address: string | null, amount: string): DexLeg => {
    const m = metaOf(address)
    return { amount: legAmount(amount, m?.decimals), symbol: symbolText(address), lookalike: m ? lookalikeOf(m, chainConfig.key) : null }
  }

  const rows: DexRowView[] = trades.map(t => {
    const at = new Date(t.timestamp)
    return {
      id: t.id,
      txHash: t.txHash,
      hashText: shortHash(t.txHash),
      dex: t.dex,
      pair: addressView(t.pairAddress),
      maker: addressView(t.maker),
      in: leg(t.tokenIn, t.amountIn),
      out: leg(t.tokenOut, t.amountOut),
      t: at.getTime(),
      ago: timeAgo(at, now),
    }
  })

  // The strip draws the same trades as the table, sized from the same price (lib/dex-size.ts).
  const swaps: DexSwap[] = trades.map(t => ({
    id: t.id, txHash: t.txHash, tokenIn: t.tokenIn, tokenOut: t.tokenOut, amountIn: t.amountIn, amountOut: t.amountOut,
  }))
  const tiles = dexStripTiles(swaps, nativeUsd, address => symbolText(address) || (address ? shortenAddress(address) : UNKNOWN_TOKEN))

  return {
    n: trades.reduce((m, t) => Math.max(m, t.blockNumber), 0),
    rows,
    strip: tiles.length > 0
      ? { tiles, legend: dexLegend(chainConfig.currency, nativeUsd !== null), summary: dexSummary(swaps, nativeUsd, chainConfig.currency) }
      : null,
  }
}

/**
 * The price the strip sizes swaps with, read at most once a minute: a miss waits out every source's timeout
 * (lib/native-price.ts), and the strip needs no fresher a price than the page's own five-minute cache gives it.
 * Never rejects (null when no source answered).
 */
const nativeUsdNow = freshFor(60_000, () => readNativeUsd())

/** Page 1 of /dex, uncached: the same order as lib/dex-page.ts, without the counts and top pairs. */
export async function queryLiveDex(): Promise<LiveDex> {
  const price = nativeUsdNow()
  const trades = await withTimeout(db.select().from(schema.dexTrades).orderBy(desc(schema.dexTrades.blockNumber)).limit(DEX_PAGE_SIZE))
  const tokens = await withTimeout(loadDexTokens(trades)).catch(() => [])
  return liveDexFrom(trades, tokens, await price)
}
