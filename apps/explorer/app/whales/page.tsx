import { fetchWhales, parseWhalePeriod, rankingNote, type WhalePeriod } from '@/lib/whales'
import { liveWhalesFrom } from '@/lib/whales-live'
import { formatTokenAmount } from '@/lib/format'
import Link from 'next/link'
import { chainConfig } from '@/lib/chain'
import { BreadcrumbJsonLd } from '@/components/seo/Breadcrumbs'
import { AdReserve } from '@/components/ads/AdReserve'
import type { Metadata } from 'next'
import { LiveWhalesTable } from '@/components/whales/LiveWhalesTable'

export const revalidate = 300

export const metadata: Metadata = {
  title: `Whale Tracker`,
  description: `Track large ${chainConfig.currency} transfers on ${chainConfig.name}. Monitor whale movements and high-value transactions on ${chainConfig.brandDomain}.`,
  alternates: { canonical: '/whales' },
}

// '7d' is deliberately absent. Neither chain retains seven days of
// `transactions` — measured 2026-08-27, BNB spans 2.23 days and ETH 4.05 — so
// "Last 7d" and "All Time" were returning byte-identical results while both
// claimed a window the data does not cover. One honest option replaces them.
// '7d' is still accepted as a period (see WhalePeriod) so existing links and
// any indexed URLs keep working; it just isn't offered.
// Every accepted period, including the retired '7d', so a legacy URL still
// captions correctly. Record<WhalePeriod, …> is exhaustive: adding a period
// without a caption is a compile error, not an "undefined" in the table caption.
const PERIOD_CAPTIONS: Record<WhalePeriod, string> = {
  '1h': 'Last 1h',
  '24h': 'Last 24h',
  '7d': 'Last 7d',
  all: 'Max',
}

// Only these are offered as buttons.
const PERIOD_LABELS: Record<string, string> = {
  '1h': PERIOD_CAPTIONS['1h'],
  '24h': PERIOD_CAPTIONS['24h'],
  all: PERIOD_CAPTIONS.all,
}

export default async function WhalesPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>
}) {
  const period = parseWhalePeriod((await searchParams).period)

  // Thresholds and tracked tokens are per-chain config. They used to be two
  // `Record<string, …>` maps indexed by `chainConfig.key` with no guard, so a
  // third chain read `undefined` and the next line 500'd the page.
  const { nativeMinWei, wrapped, stablecoins } = chainConfig.whales
  const tokenFilters = [wrapped, ...stablecoins]

  const ranking = await fetchWhales(period, nativeMinWei, tokenFilters)
  const { nativeUsd } = ranking

  return (
    <div className="max-w-7xl mx-auto px-4 py-8">
      <BreadcrumbJsonLd items={[{ name: 'Whale Tracker' }]} />
      <div className="mb-5">
        <p className="k">{'// '}whales</p>
        <h1 className="mt-2 text-[clamp(26px,3.4vw,40px)] font-bold leading-[1.05] tracking-[-0.03em] text-ink">Whale Tracker</h1>
        <p className="mt-2 max-w-3xl text-sm text-ink2">
          Large transfers on {chainConfig.name} — native (≥{formatTokenAmount(nativeMinWei, 18)} {chainConfig.currency}), {wrapped.symbol}
          {stablecoins.length > 0 && <>, and stablecoins (≥${formatTokenAmount(stablecoins[0].minValue, stablecoins[0].decimals)})</>}
        </p>
        <p className="text-mut text-xs mt-1">
          {rankingNote(chainConfig.currency, wrapped.symbol, nativeUsd !== null)}
        </p>
        {period === 'all' && (
          <p className="text-mut text-xs mt-1">
            Max covers everything currently retained, which is a few days rather than the full chain history.
          </p>
        )}
      </div>

      {/* Period filter */}
      <div className="flex gap-2 mb-6">
        {Object.entries(PERIOD_LABELS).map(([key, label]) => (
          <Link
            key={key}
            href={`/whales?period=${key}`}
            className={`rounded-[9px] border px-3 py-1.5 text-sm font-medium transition-colors ${
              period === key
                ? 'border-acc text-acc-ink'
                : 'border-hair text-ink2 hover:border-hair3'
            }`}
          >
            {label}
          </Link>
        ))}
      </div>

      {/* The ranking is a cached snapshot retaken every few minutes; an open page picks up each new one. Keyed by
          period: a period link keeps this component mounted, and it must start from that period's ranking, not
          hold the last one's. */}
      <LiveWhalesTable
        key={period}
        initial={liveWhalesFrom(ranking)}
        period={period}
        caption={`Large transfers on ${chainConfig.name} — ${PERIOD_CAPTIONS[period]}`}
      />

      {/* After the table, so on a phone the transfers come first. The placement id is the settings key and keeps its name. */}
      <AdReserve
        context="whales"
        placement="whales_before_table"
        variant="compact"
        className="mt-6"
      />
    </div>
  )
}
