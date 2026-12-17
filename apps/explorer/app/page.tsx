import { db, schema } from '@/lib/db'
import { desc, sql } from 'drizzle-orm'
import Link from 'next/link'
import { timeAgo } from '@/lib/format'
import { toBlockRowView } from '@/components/blocks/BlockTable'
import { LiveBlockTable } from '@/components/home/LiveBlockTable'
import { LiveTxTable } from '@/components/home/LiveTxTable'
import { toTxRowView } from '@/lib/tx-row-view'
import { LiveBlockTape } from '@/components/home/LiveBlockTape'
import { LiveLatestBlock } from '@/components/home/LiveLatestBlock'
import { LiveTx24h } from '@/components/home/LiveTx24h'
import { LiveMarketCap } from '@/components/home/LiveMarketCap'
import { LivePrice } from '@/components/home/LivePrice'
import { SearchBar } from '@/components/layout/SearchBar'
import { AutoRefresh } from '@/components/ui/AutoRefresh'
import { chainConfig } from '@/lib/chain'
import { brandBy, maintainedBy, site } from '@/lib/site-identity'
import { AdReserve } from '@/components/ads/AdReserve'
import { swallowed } from '@/lib/observability'
import { fetchNativeQuote } from '@/lib/native-price'
import { getCirculatingSupply } from '@/lib/native-supply'
import { encodeTape, gasPct, LATEST_BLOCKS, TAPE_LATEST, type TapeTuple } from '@/lib/tape'

// Shared ISR cache: one server render per 30s, served to all users from cache in between.
// This replaces force-dynamic (which rendered fresh for every request) — the primary cause
// Revalidate every 60s. Higher frequency causes concurrent renders that OOM the 1280 MB heap.
export const revalidate = 60

const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      '@id': `https://${chainConfig.domain}/#website`,
      url: `https://${chainConfig.domain}`,
      name: brandBy(chainConfig.brandDomain, site),
      description: `An open, independent ${chainConfig.name} block explorer${maintainedBy(site)}.`,
      potentialAction: {
        '@type': 'SearchAction',
        target: {
          '@type': 'EntryPoint',
          urlTemplate: `https://${chainConfig.domain}/search?q={search_term_string}`,
        },
        'query-input': 'required name=search_term_string',
      },
    },
    // The hosted sites' publisher. A self-hosted copy is not MDT and does not claim these profiles.
    ...(site.selfHosted ? [] : [{
      '@type': 'Organization',
      '@id': `https://${chainConfig.domain}/#organization`,
      name: 'Measurable Data Token (MDT)',
      url: 'https://mdt.io',
      sameAs: [
        'https://mdt.io',
        'https://github.com/nicemdt',
        'https://twitter.com/nicemdt',
        'https://bnbscan.com',
        'https://ethscan.io',
      ],
    }]),
  ],
}

/** Count transactions indexed in the last 24 hours.
 *
 * Anchors the cutoff to the indexer tip's wall-clock timestamp (not `NOW()`),
 * so the window stays exactly 24h even when the indexer is lagging or when
 * block time varies (ETH missed slots, BSC occasional slow blocks).
 *
 * Sums blocks.tx_count instead of COUNTing the huge transactions table, which
 * keeps the homepage cheap even when crawler pressure ties up DB connections.
 * Returns null on error/timeout so the caller can distinguish "unknown" from
 * a genuine zero.
 */
async function fetchTxCount24h(latestBlock: { timestamp: Date } | undefined): Promise<number | null> {
  if (!latestBlock) return null
  const cutoff = new Date(latestBlock.timestamp.getTime() - 24 * 60 * 60 * 1000)
  try {
    const result = await db.execute(
      sql`SELECT COALESCE(SUM(tx_count), 0)::int AS cnt FROM blocks WHERE timestamp > ${cutoff.toISOString()}`
    )
    return Number(Array.from(result)[0]?.cnt ?? 0)
  } catch {
    return null
  }
}

export default async function HomePage() {
  let latestBlocks: typeof schema.blocks.$inferSelect[] = []
  let latestTxs: typeof schema.transactions.$inferSelect[] = []
  // DB queries get a 15s timeout so build-time SSG doesn't hang when the DB is
  // cold or under heavy indexer load. ISR fills in real data on first visitor.
  function dbTimeout<T>(p: Promise<T>, fallback: T): Promise<T> {
    return Promise.race([p, new Promise<T>(r => setTimeout(() => r(fallback), 15_000))])
  }

  const [blocksResult, txsResult, nativePrice, supply] = await Promise.all([
    dbTimeout(db.select().from(schema.blocks).orderBy(desc(schema.blocks.number)).limit(TAPE_LATEST).catch(swallowed('home/blocks', [])), []),
    dbTimeout(db.select().from(schema.transactions).orderBy(desc(schema.transactions.timestamp)).limit(7).catch(swallowed('home/txs', [])), []),
    fetchNativeQuote(60), // the page's own cache window (see `revalidate`), not the lib's five minutes
    getCirculatingSupply(),
  ])

  // Cap = the reliable Binance price × supply, so it shows whenever the price does.
  // Supply is ~constant over 24h, so the cap's 24h change tracks the price's.
  const marketCap = nativePrice && nativePrice.price > 0
    ? { value: nativePrice.price * supply, change24h: nativePrice.change24h, supply }
    : null

  latestBlocks = blocksResult
  latestTxs = txsResult

  const latestBlock = latestBlocks[0]
  const tapeTuples: TapeTuple[] = latestBlocks.map(b => [
    b.number,
    Math.floor(new Date(b.timestamp).getTime() / 1000),
    b.txCount,
    gasPct(b.gasUsed, b.gasLimit),
  ])
  const txCount24h = await dbTimeout(fetchTxCount24h(latestBlock), null)

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <AutoRefresh intervalMs={30000} />

      {/* Hero */}
      <div className="hero">
        <p className="k">{'// '}{chainConfig.name} · block explorer</p>
        <h1 className="hero-h">
          Read {chainConfig.name},{' '}<span className="whitespace-nowrap">block by block.</span>
        </h1>
        <p className="hero-p">
          {site.maintainer ? (
            <>
              Maintained by{' '}
              {site.maintainer.url ? (
                <a
                  href={site.maintainer.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="lk-u font-medium"
                >
                  {site.maintainer.name}
                </a>
              ) : (
                site.maintainer.name
              )}
              {' '}— open, independent, and community-driven.
            </>
          ) : (
            'Open, independent, and community-driven.'
          )}
        </p>
        <div className="mt-7 max-w-[720px]">
          <SearchBar size="lg" />
        </div>
      </div>

      <LiveBlockTape tape={encodeTape(tapeTuples)} chainName={chainConfig.name} />

      <div className="max-w-7xl mx-auto px-4 py-8">
        {/* Stats */}
        <h2 className="sr-only">Network overview</h2>
        <div className="ledger mb-8">
          <LiveLatestBlock
            block={latestBlock ? [latestBlock.number, Math.floor(new Date(latestBlock.timestamp).getTime() / 1000)] : null}
            ago={latestBlock ? timeAgo(new Date(latestBlock.timestamp)) : null}
          />
          <LiveTx24h
            count={txCount24h}
            last={latestTxs[0] ? Math.floor(new Date(latestTxs[0].timestamp).getTime() / 1000) : null}
            lastText={latestTxs[0] ? `last ${timeAgo(new Date(latestTxs[0].timestamp))}` : null}
          />
          <LiveMarketCap
            label={`${chainConfig.currency} Market Cap`}
            value={marketCap?.value ?? null}
            change24h={marketCap?.change24h ?? null}
            supply={marketCap?.supply ?? null}
          />
          <LivePrice
            label={`${chainConfig.currency} Price`}
            price={nativePrice?.price ?? null}
            change24h={nativePrice?.change24h ?? null}
          />
        </div>

        <AdReserve
          context="home"
          placement="home_after_stats"
          className="mb-8"
        />

        {/* Two-column layout */}
        <div className="two">
          <section className="min-w-0">
            <SectionHeader title="Latest Blocks" href="/blocks" />
            <LiveBlockTable
              // Only what the compact list shows goes to the client (no bigint gas figures).
              rows={latestBlocks.slice(0, LATEST_BLOCKS).map(b => { const { number, t, ago, txCount } = toBlockRowView(b); return { number, t, ago, txCount } })}
              caption={`Recent blocks on ${chainConfig.name}`}
            />
          </section>
          <section className="min-w-0">
            <SectionHeader title="Latest Transactions" href="/txs" />
            <LiveTxTable rows={latestTxs.map(tx => toTxRowView(tx))} caption={`${chainConfig.name} transactions`} />
          </section>
        </div>

        {/* Crawlable intro — the only prose on the homepage; stays server-rendered */}
        <section className="mt-10 max-w-3xl">
          <h2 className="h2 mb-2">What is {chainConfig.brandName}?</h2>
          <div className="text-sm text-ink2 space-y-3">
            <p>
              {chainConfig.brandDomain} is an open, independent {chainConfig.name} block
              explorer{maintainedBy(site)}. It tracks blocks and
              transactions in real time and offers a{' '}
              <Link href="/token" className="lk-u">token directory</Link>,{' '}
              <Link href="/dex" className="lk-u">DEX trade tracker</Link>,{' '}
              <Link href="/gas" className="lk-u">gas tracker</Link>,{' '}
              <Link href="/whales" className="lk-u">whale tracker</Link>, and a free{' '}
              <Link href="/api-docs" className="lk-u">REST API</Link>
              {' '}— no account required.
            </p>
            {chainConfig.peerUrl ? (
              <p>
                The same open-source engine,{' '}
                <a href="https://altscan.io" className="lk-u">Altscan</a>,
                powers our sister explorer at{' '}
                <a href={chainConfig.peerUrl} className="lk-u">
                  {chainConfig.peerUrl.replace('https://', '')}
                </a>
                . Read more <Link href="/about" className="lk-u">about the project</Link>.
              </p>
            ) : (
              <p>
                It runs on <a href="https://altscan.io" className="lk-u">Altscan</a>, an open-source explorer
                engine. Read more <Link href="/about" className="lk-u">about the project</Link>.
              </p>
            )}
          </div>
        </section>
      </div>
    </>
  )
}

function SectionHeader({ title, href }: { title: string; href: string }) {
  return (
    <div className="sec">
      <h2 className="h2">{title}</h2>
      <Link href={href} className="text-sm text-acc-ink hover:underline">View all →</Link>
    </div>
  )
}
