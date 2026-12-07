import type { ReactNode } from 'react'
import Link from 'next/link'
import { TileStrip } from '@/components/tape/TileStrip'
import { LookalikeBadge } from '@/components/ui/LookalikeBadge'
import { timeAgo } from '@/lib/time-ago'
import type { Lookalike } from '@/lib/lookalike-note'
import type { StripTile } from '@/lib/tape'

/** An address as AddressLink draws it in a list (lib/dex-live.ts works it out on the server). */
export interface DexAddress { href: string; text: string; title: string; mono: boolean }

/** One side of a swap: the amount ("—" for unknown decimals), the symbol ('' for no metadata) and any lookalike flag. */
export interface DexLeg { amount: string; symbol: string; lookalike: Lookalike | null }

export interface DexRowView {
  id: number
  txHash: string
  hashText: string
  dex: string
  pair: DexAddress
  maker: DexAddress
  in: DexLeg
  out: DexLeg
  /** The trade's time, ms. */
  t: number
  /** `timeAgo` at render on the server, for a first client render that matches the HTML. */
  ago: string
}

/**
 * A page of /dex: `n` is its newest trade's block (0 when it has none), `strip` the recent-swaps strip over the same
 * trades (null when there are none). What /api/dex returns for page 1.
 */
export interface LiveDex {
  n: number
  rows: DexRowView[]
  strip: { tiles: StripTile[]; legend: string; summary: string } | null
}

function Addr({ a }: { a: DexAddress }) {
  // AddressLink's markup: it never prefetches (the edge challenges /address/).
  return (
    <Link href={a.href} prefetch={false} title={a.title} className={`text-acc-ink hover:underline ${a.mono ? 'font-mono' : ''} `}>
      {a.text}
    </Link>
  )
}

function Leg({ leg }: { leg: DexLeg }) {
  return (
    <td>
      {leg.amount}
      {leg.symbol && <span className="inline-block text-mut ml-1 text-xs">{leg.symbol}</span>}
      {leg.lookalike && <LookalikeBadge lookalike={leg.lookalike} className="ml-1" />}
    </td>
  )
}

/**
 * /dex's strip and Recent Trades table. `above` goes between them (the stats and top pairs), `below` under the
 * table (pagination). `now` (ms) re-derives each row's age; without it rows show the age they were rendered with.
 */
export function DexTradesView({ data, chainName, empty, above, below, now = null }: {
  data: LiveDex
  chainName: string
  empty: { title: string; detail: string }
  above?: ReactNode
  below?: ReactNode
  now?: number | null
}) {
  const { strip, rows } = data
  const sized = strip ? strip.tiles.filter(t => !t.hatch).length : 0
  return (
    <>
      {strip && (
        <TileStrip
          entry="last"
          tiles={strip.tiles}
          title={`${strip.tiles.length} swaps, oldest to newest`}
          stats={{ main: `${sized} priced`, side: `${strip.tiles.length - sized} not priced` }}
          label={`${chainName} recent swaps, width is USD size, hatched tiles are not priced`}
          legend={strip.legend}
          summary={strip.summary}
        />
      )}
      <div className={`max-w-7xl mx-auto px-4 pb-8${strip ? ' pt-6' : ''}`}>
        {above}
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold tracking-[-0.02em] text-ink">Recent Trades</h2>
        </div>
        <div className="bg-card rounded-xl border border-hair overflow-hidden mb-4">
          <div className="overflow-x-auto">
          <table className="dt">
            <caption className="sr-only">Recent DEX trades on {chainName}</caption>
            <thead>
              <tr>
                <th scope="col">Tx Hash</th>
                <th scope="col" className="hidden sm:table-cell">DEX</th>
                <th scope="col" className="hidden sm:table-cell">Pair</th>
                <th scope="col">Amount In</th>
                <th scope="col">Amount Out</th>
                <th scope="col" className="hidden sm:table-cell">Maker</th>
                <th scope="col" className="hidden sm:table-cell">Age</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(t => (
                <tr key={t.id}>
                  <td className="whitespace-nowrap">
                    <Link href={`/tx/${t.txHash}`} className="text-acc-ink hover:underline">
                      {t.hashText}
                    </Link>
                  </td>
                  <td className="text-ink2 hidden sm:table-cell">{t.dex}</td>
                  <td className="hidden sm:table-cell"><Addr a={t.pair} /></td>
                  <Leg leg={t.in} />
                  <Leg leg={t.out} />
                  <td className="hidden sm:table-cell"><Addr a={t.maker} /></td>
                  <td className="text-mut hidden sm:table-cell">{now === null ? t.ago : timeAgo(new Date(t.t), now)}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan={7} className="py-16 text-center font-sans"><p className="text-ink2 text-lg mb-1">{empty.title}</p><p className="text-mut text-sm">{empty.detail}</p></td></tr>
              )}
            </tbody>
          </table>
          </div>
        </div>
        {below}
      </div>
    </>
  )
}
