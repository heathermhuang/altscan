import type { CSSProperties } from 'react'
import Link from 'next/link'
import { gasPct } from '@/lib/tape'
import { timeAgo } from '@/lib/time-ago'

/**
 * One block row, ready to display (components/blocks/BlockTable.tsx builds them). Nothing here needs
 * ethers or the chain config, so the same markup renders in a server page and in the homepage's live list.
 */
export interface BlockRowView {
  number: number
  /** Unix seconds. */
  t: number
  /** `timeAgo` at render on the server, for a first client render that matches the HTML. */
  ago: string
  txCount: number
  /** The short validator address; only the full table shows it. */
  validator?: string
  gasUsed?: string | bigint | null
  gasLimit?: string | bigint | null
}

// Fixed locale: the same string on server and client, so hydration cannot mismatch.
const fmt = (n: number) => n.toLocaleString('en-US')

/**
 * The markup of BlockTable, from rows in BlockRowView form. `now` (ms) re-derives each row's age;
 * without it the rows show the age they were rendered with.
 */
export function BlockTableView({ rows, caption, compact = false, gasBar = false, now = null }: {
  rows: BlockRowView[]
  caption: string
  compact?: boolean
  /** A bar under Gas Used, filled to the block's share of its gas limit. Off by default: it is per-row markup. */
  gasBar?: boolean
  now?: number | null
}) {
  return (
    <div className="card">
      <div className="overflow-x-auto">
      <table className="dt dt-a">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Block</th>
            <th scope="col">Age</th>
            <th scope="col">Txns</th>
            {!compact && <th scope="col" className="hidden sm:table-cell">Validator</th>}
            {!compact && <th scope="col" className="hidden sm:table-cell">Gas Used</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(b => (
            <tr key={b.number}>
              <td>
                <Link href={`/blocks/${b.number}`} className="font-medium">
                  {fmt(b.number)}
                </Link>
              </td>
              <td className="text-mut">{now === null ? b.ago : timeAgo(new Date(b.t * 1000), now)}</td>
              <td>{fmt(b.txCount)}</td>
              {!compact && (
                <td className="text-mut hidden sm:table-cell font-mono">
                  {b.validator}
                </td>
              )}
              {!compact && (
                <td className="text-mut hidden sm:table-cell">
                  <GasUsed block={b} bar={gasBar} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  )
}

/** Gas Used cell. No gas figure (null, or 0n for an empty block) reads "—", with no bar. */
function GasUsed({ block, bar }: { block: BlockRowView; bar: boolean }) {
  if (!block.gasUsed) return <>—</>
  const pct = gasPct(block.gasUsed, block.gasLimit)
  return (
    <>
      {fmt(Number(block.gasUsed))}
      {bar && (
        <>
          {' '}({pct}%)
          <span className="gbar" style={{ '--g': `${pct}%` } as CSSProperties} />
        </>
      )}
    </>
  )
}
