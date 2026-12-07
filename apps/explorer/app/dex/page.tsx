import { dbErrorMessage } from '@altscan/db'
import {
  fetchDexPage, DEX_PAGE_SIZE, TOP_PAIRS_WINDOW, type CachedDexTrade, type TokenMeta, type TopPair,
} from '@/lib/dex-page'
import { liveDexFrom } from '@/lib/dex-live'
import { dexEmptyState } from '@/lib/dex-empty'
import { parsePageParam } from '@/lib/list-pages'
import { MAX_LIST_ROWS } from '@/lib/list-depth'
import { formatEstimate } from '@/lib/format'
import { Pagination } from '@/components/ui/Pagination'
import { chainConfig } from '@/lib/chain'
import { BreadcrumbJsonLd } from '@/components/seo/Breadcrumbs'
import { AdReserve } from '@/components/ads/AdReserve'
import type { Metadata } from 'next'
import { AddressLink } from '@/components/ui/AddressLink'
import { DexTradesView } from '@/components/dex/DexTradesView'
import { LiveDexTrades } from '@/components/dex/LiveDexTrades'

export const metadata: Metadata = {
  title: `DEX Trades`,
  description: `Live decentralized exchange trades on ${chainConfig.name}. View recent swaps, pairs, and amounts on ${chainConfig.brandDomain}.`,
  alternates: { canonical: '/dex' },
}

// Next.js statically analyses route segment config and cannot resolve an
// imported identifier here — `export const revalidate = DEX_REVALIDATE_SECONDS`
// fails the BUILD with "Unknown identifier at revalidate", which typecheck and
// the test suite both pass because CI never builds the explorer. It must be a
// literal. `revalidate-parity.test.ts` pins it to the cache TTL so the two
// cannot drift.
export const revalidate = 300

// What this page covers, said once so the intro and the FAQ JSON-LD cannot drift apart.
const dexScope = `Swaps from ${chainConfig.dex.primary} and compatible AMM pairs, indexed from on-chain Swap events.`

export default async function DexPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>
}) {
  const page = parsePageParam((await searchParams).page, DEX_PAGE_SIZE)

  let trades: CachedDexTrade[] = []
  let totalTrades = 0
  let topPairs: TopPair[] = []
  let nativeUsd: number | null = null
  let tokens: TokenMeta[] = []
  let loadFailed = false

  try {
    const data = await fetchDexPage(page)
    trades = data.trades
    totalTrades = data.totalTrades
    topPairs = data.topPairs
    nativeUsd = data.nativeUsd
    tokens = data.tokens
  } catch (err) {
    loadFailed = true
    console.error('[dex] page query failed:', dbErrorMessage(err))
  }
  const empty = dexEmptyState(loadFailed, chainConfig.dex.primary)
  // The strip and the table, formatted once (lib/dex-live.ts), the same way /api/dex formats its answers.
  const view = liveDexFrom(trades, tokens, nativeUsd)

  const above = (
    <>
      {/* Stats row */}
      <dl className="ledger [--cols:2] mb-6">
        <Fact label="Total trades (est.)" value={formatEstimate(totalTrades)} />
        <Fact label="DEXes in top pairs" value={topPairs.length > 0 ? new Set(topPairs.map(p => p.dex)).size : '—'} />
      </dl>

      {/* Top Pairs */}
      {topPairs.length > 0 && (
        <div className="bg-card rounded-xl border border-hair mb-6 overflow-hidden">
          <div className="px-4 py-3 border-b border-hair">
            <h2 className="font-semibold tracking-[-0.02em] text-ink">Top Pairs by Trade Count <span className="text-xs font-normal text-mut">(last {TOP_PAIRS_WINDOW.toLocaleString()} trades)</span></h2>
          </div>
          <div className="overflow-x-auto">
          <table className="dt">
            <caption className="sr-only">Top trading pairs by trade count over the last {TOP_PAIRS_WINDOW.toLocaleString()} trades on {chainConfig.name}</caption>
            <thead>
              <tr>
                <th scope="col" className="hidden sm:table-cell">#</th>
                <th scope="col">Pair Address</th>
                <th scope="col" className="hidden sm:table-cell">DEX</th>
                <th scope="col">Trades</th>
              </tr>
            </thead>
            <tbody>
              {topPairs.map((pair, i) => (
                <tr key={pair.pair_address}>
                  <td className="text-mut hidden sm:table-cell">{i + 1}</td>
                  <td>
                    <AddressLink address={pair.pair_address} />
                  </td>
                  <td className="text-ink2 hidden sm:table-cell">{pair.dex}</td>
                  <td className="font-semibold">{pair.trade_count.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}
    </>
  )
  const below = (
    <>
      <Pagination
        page={page}
        total={Math.min(totalTrades, MAX_LIST_ROWS)}
        perPage={DEX_PAGE_SIZE}
        rowsOnPage={trades.length}
        baseUrl="/dex"
      />

      {/* After the tables, so on a phone the trades come first. The placement id is the settings key and keeps its name. */}
      <AdReserve
        context="dex"
        placement="dex_after_stats"
        variant="compact"
        className="mt-6"
      />
    </>
  )

  return (
    <>
    <div className="max-w-7xl mx-auto px-4 pt-8">
      <BreadcrumbJsonLd items={[{ name: 'DEX Trades' }]} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: [
            { '@type': 'Question', name: `What are DEX trades on ${chainConfig.name}?`, acceptedAnswer: { '@type': 'Answer', text: `DEX (Decentralized Exchange) trades are token swaps executed directly on ${chainConfig.name} through automated market maker (AMM) protocols like ${chainConfig.dex.primary}. Unlike centralized exchanges, DEX trades happen on-chain — every swap is a blockchain transaction that anyone can verify.` } },
            { '@type': 'Question', name: `Which DEXes does ${chainConfig.brandDomain} track?`, acceptedAnswer: { '@type': 'Answer', text: `${dexScope} Trades are detected by monitoring Swap event logs emitted by pair contracts.` } },
          ],
        }) }}
      />
      <div className="mb-5">
        <p className="k">{'// '}dex</p>
        <h1 className="mt-2 text-[clamp(26px,3.4vw,40px)] font-bold leading-[1.05] tracking-[-0.03em] text-ink">DEX Trades</h1>
        <p className="mt-2 max-w-3xl text-sm text-ink2">
          Decentralized exchange activity on {chainConfig.name}. {dexScope}
        </p>
      </div>
    </div>

    {/* Page 1 is live, strip and table, as /txs is; a later page is history and stays put. */}
    {page === 1 && view.rows.length > 0 ? (
      <LiveDexTrades initial={view} chainName={chainConfig.name} empty={empty} above={above} below={below} />
    ) : (
      <DexTradesView data={view} chainName={chainConfig.name} empty={empty} above={above} below={below} />
    )}
    </>
  )
}

function Fact({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="k">{label}</dt>
      <dd className="mt-1 break-words font-mono text-[15px] text-ink">{value}</dd>
    </div>
  )
}
