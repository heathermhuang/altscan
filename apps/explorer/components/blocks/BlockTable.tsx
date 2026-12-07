import { timeAgo } from '@/lib/format'
import { chainConfig } from '@/lib/chain'
import { shortenAddress } from '@/lib/address-display'
import { BlockTableView, type BlockRowView } from './BlockTableView'

interface BlockRow {
  number: number
  timestamp: Date
  miner: string
  txCount: number
  gasUsed: string | bigint | null
  gasLimit: string | bigint | null
}

/** A block formatted for BlockTableView, on the server. */
export function toBlockRowView(b: BlockRow, now: number = Date.now()): BlockRowView {
  const date = new Date(b.timestamp)
  return {
    number: b.number,
    t: Math.floor(date.getTime() / 1000),
    ago: timeAgo(date, now),
    txCount: b.txCount,
    validator: shortenAddress(b.miner),
    // Strings, so a row can cross to the client and through JSON; no gas (0 or null) stays null and reads "—".
    gasUsed: b.gasUsed ? String(b.gasUsed) : null,
    gasLimit: b.gasLimit == null ? null : String(b.gasLimit),
  }
}

export function BlockTable({ blocks, compact = false, gasBar = false }: {
  blocks: BlockRow[]
  compact?: boolean
  /** A bar under Gas Used, filled to the block's share of its gas limit. Off by default: it is per-row markup. */
  gasBar?: boolean
}) {
  return (
    <BlockTableView
      rows={blocks.map(b => toBlockRowView(b))}
      caption={`Recent blocks on ${chainConfig.name}`}
      compact={compact}
      gasBar={gasBar}
    />
  )
}
