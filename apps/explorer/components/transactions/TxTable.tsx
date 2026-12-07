import { chainConfig } from '@/lib/chain'
import { toTxRowView, type TxRowSource } from '@/lib/tx-row-view'
import { TxTableView } from './TxTableView'

interface TxRow extends TxRowSource {
  /**
   * null when the source cannot know it. A block fetched from RPC carries the
   * transaction bodies but not their receipts, so status is genuinely unknown
   * there — rendering "Success" for every row would be a fabrication.
   */
  status?: boolean | null
  gasUsed?: bigint | string | null
}

export function TxTable({ txs, compact = false, showStatus = true }: {
  txs: TxRow[]
  compact?: boolean
  /** Hide the Status column entirely when no row can supply a real value. */
  showStatus?: boolean
}) {
  return (
    <TxTableView
      rows={txs.map(tx => toTxRowView(tx))}
      caption={`${chainConfig.name} transactions`}
      compact={compact}
      showStatus={showStatus}
    />
  )
}
