import { formatGwei } from '@/lib/format'
import { chainConfig } from '@/lib/chain'
import { BreadcrumbJsonLd } from '@/components/seo/Breadcrumbs'
import { AdReserve } from '@/components/ads/AdReserve'
import type { Metadata } from 'next'
import { swallow, swallowed } from '@/lib/observability'
import { confirmationWindow } from '@/lib/confirmation-window'
import { GAS_TIER_BLOCKS } from '@/lib/gas-tiers'
import { fetchGasTiers, GAS_REVALIDATE_SECONDS } from '@/lib/gas-percentiles'
import { createPageCache } from '@/lib/page-cache'
import { queryGasTape } from '@/lib/gas-tape-query'
import { buildGasView, readFeeRpc } from '@/lib/gas-view'
import { GasCalculator, GasPoller, LiveGasCard, LiveGasStrip, LiveGasTiers } from '@/components/gas/LiveGas'
import { fetchNativeUsd, NATIVE_PRICE_BUDGET_MS } from '@/lib/native-price'
import { withTimeout } from '@/lib/with-timeout'

// A literal, as Next requires; revalidate-parity.test.ts pins it to GAS_REVALIDATE_SECONDS, the TTL of both caches below.
export const revalidate = 45

export const metadata: Metadata = {
  title: `Gas Tracker`,
  description: `Live ${chainConfig.name} gas price tracker and fee calculator. Check current slow, standard, and fast gas fees in Gwei, and what a transfer or swap costs, on ${chainConfig.brandDomain}.`,
  alternates: { canonical: '/gas' },
}

// The tape's one query, behind the data cache (module scope, so it is built once). A failure is swallowed
// OUTSIDE the cache: a rejection is never stored, and the page just draws without the strip.
const cachedTape = createPageCache('gas-tape', GAS_REVALIDATE_SECONDS, queryGasTape)

const readTape = () => cachedTape().catch(swallowed('gas/tape', null))

export default async function GasPage() {
  const tapeQuery = readTape()   // beside the RPC reads below; it never rejects
  // The tiers come from the indexed blocks (cached), the headline card from the node: start both together.
  let tiersFailed = false
  const tiersRead = fetchGasTiers().catch((e) => { swallow('gas/tiers', e); tiersFailed = true; return null })
  // The calculator's USD price; no source answering in time is null, and it shows the coin amount alone.
  const usdRead = withTimeout(fetchNativeUsd(), NATIVE_PRICE_BUDGET_MS).catch(() => null)
  const fee = await readFeeRpc()   // RPC down: zeros, and the page still renders
  // Per-chain network floor. '0' means the chain enforces none.
  const MIN_GAS_PRICE = BigInt(chainConfig.minGasPriceWei)
  const hasGasFloor = MIN_GAS_PRICE > 0n
  const floorGwei = formatGwei(MIN_GAS_PRICE)

  const tiers = await tiersRead
  // The strip, the tiers and the card, formatted; the live parts start from it and /api/gas sends the same shape.
  const view = buildGasView(await tapeQuery, tiers, tiersFailed, fee)

  return (
    <>
    <div className="max-w-7xl mx-auto px-4 pt-8">
      <BreadcrumbJsonLd items={[{ name: 'Gas Tracker' }]} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: [
            { '@type': 'Question', name: `What is gas on ${chainConfig.name}?`, acceptedAnswer: { '@type': 'Answer', text: `Gas is the unit that measures the computational effort required to execute transactions on ${chainConfig.name}. Every transaction — from a simple transfer to a complex smart contract call — requires gas. Gas prices are denominated in Gwei (1 Gwei = 0.000000001 ${chainConfig.currency}).` } },
            { '@type': 'Question', name: `How are ${chainConfig.name} gas fees calculated?`, acceptedAnswer: { '@type': 'Answer', text: `Gas fees = Gas Used × Gas Price (in Gwei). ${chainConfig.features.hasEip1559 ? 'The base fee' : 'The gas price'} is set by the network based on demand. During high-traffic periods, gas prices increase. ${hasGasFloor ? `${chainConfig.name} has a low network minimum gas price of ${floorGwei} Gwei.` : ''}${chainConfig.features.hasEip1559 ? ` ${chainConfig.name} uses EIP-1559 with a base fee that adjusts dynamically plus an optional priority fee (tip) to validators.` : ''}` } },
            { '@type': 'Question', name: 'What is the difference between slow, standard, and fast gas?', acceptedAnswer: { '@type': 'Answer', text: `Slow, standard and fast are the 25th, 50th and 75th percentile of what transactions paid in the last ${GAS_TIER_BLOCKS} blocks: ${chainConfig.features.hasEip1559 ? "the priority fee (tip), added to the newest indexed block's base fee" : 'the gas price'}. Paying a higher percentile means paying more than more of those transactions did, which makes quick inclusion more likely.` } },
          ],
        }) }}
      />
      <div className="mb-5">
        <p className="k">{'// '}gas</p>
        <h1 className="mt-2 text-[clamp(26px,3.4vw,40px)] font-bold leading-[1.05] tracking-[-0.03em] text-ink">Gas Tracker</h1>
        <p className="mt-2 max-w-3xl text-sm text-ink2">
          {chainConfig.name} gas prices, updated live as blocks are indexed. Gas is the fee paid to validators for processing transactions — higher gas means faster confirmation.
          {hasGasFloor && ` ${chainConfig.name} maintains a low minimum gas price of ${floorGwei} Gwei with typical confirmation in ${confirmationWindow(chainConfig.blockTime)}.`}
          {chainConfig.features.hasEip1559 && ` ${chainConfig.name} gas fluctuates with network demand, using EIP-1559 base fee mechanics.`}
        </p>
      </div>
    </div>

    <GasPoller />
    <LiveGasStrip initial={view} />

    <div className={`max-w-7xl mx-auto px-4 pb-8${view.strip ? ' pt-6' : ''}`}>
      <LiveGasTiers initial={view} />

      <AdReserve
        context="gas"
        placement="gas_top"
        className="mb-8"
      />

      <LiveGasCard initial={view} floorGwei={floorGwei} />

      <GasCalculator initial={view} currency={chainConfig.currency} usd={await usdRead} />

      <div className="rounded-xl border border-hair bg-card p-4">
        <p className="text-sm text-ink2">
          The current {view.card.label} is fetched live from the {chainConfig.name} RPC; Slow, Standard and Fast come from the indexed blocks.
          {hasGasFloor
            ? ` ${chainConfig.name} has a low network minimum gas price of ${floorGwei} Gwei — validators will not include transactions below this threshold even if the quoted gas price is lower. Transactions are typically confirmed within 1-3 blocks (${confirmationWindow(chainConfig.blockTime)}).`
            : ` Transactions are typically confirmed within 1-3 blocks (${confirmationWindow(chainConfig.blockTime)}).`
          }
        </p>
      </div>
    </div>
    </>
  )
}
