import Link from 'next/link'
import { Badge } from '@/components/ui/Badge'
import { timeAgo } from '@/lib/time-ago'

/**
 * One transaction row, already formatted for display (lib/tx-row-view.ts: toTxRowView). The checksums,
 * address labels and native amounts are worked out on the server, so this view needs neither ethers
 * nor the address book and renders the same in a server page and in the homepage's live list.
 */
export interface TxRowView {
  hash: string
  /** `shortHash(hash)`. */
  hashText: string
  /** Unix seconds. */
  t: number
  /** `timeAgo` at render on the server, for a first client render that matches the HTML. */
  ago: string
  from: { href: string; text: string }
  /** null for a contract creation. */
  to: { href: string; text: string } | null
  /** "1.2345 BNB". */
  value: string
  /** null when the source cannot know it (see TxTable). */
  status: boolean | null
}

/**
 * The markup of TxTable, from rows in TxRowView form. `now` (ms) re-derives each row's age; without
 * it the rows show the age they were rendered with.
 */
export function TxTableView({ rows, caption, compact = false, showStatus = true, now = null }: {
  rows: TxRowView[]
  caption: string
  compact?: boolean
  showStatus?: boolean
  now?: number | null
}) {
  return (
    <div className="card">
      <div className="overflow-x-auto">
      {/* `.dt-tx` (app/globals.css) turns each row into a three-line card under 640px from these same
          cells, so every column is in the DOM at every width; `compact` only drops To from 640px up. */}
      <table className={compact ? 'dt dt-tx dt-tx-c dt-a' : 'dt dt-tx dt-a'}>
        <caption className="sr-only">{caption}</caption>
        <thead className="max-sm:sr-only">
          <tr>
            <th scope="col">Tx Hash</th>
            <th scope="col">Age</th>
            <th scope="col">From</th>
            <th scope="col">To</th>
            <th scope="col">Value</th>
            {showStatus && <th scope="col">Status</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(tx => (
            <tr key={tx.hash}>
              <td>
                <Link href={`/tx/${tx.hash}`} prefetch={false}>{tx.hashText}</Link>
              </td>
              <td className="text-mut">{now === null ? tx.ago : timeAgo(new Date(tx.t * 1000), now)}</td>
              <td>
                {/* AddressLink's `plain`, `title={false}` form: it never prefetches (see AddressLink). */}
                <Link href={tx.from.href} prefetch={false}>{tx.from.text}</Link>
              </td>
              <td>
                {tx.to ? (
                  <Link href={tx.to.href} prefetch={false}>{tx.to.text}</Link>
                ) : (
                  <span className="text-mut">Contract Creation</span>
                )}
              </td>
              <td>{tx.value}</td>
              {showStatus && (
                tx.status == null ? (
                  <td>
                    <span className="text-mut">—</span>
                  </td>
                ) : (
                  // tx-ok / tx-bad colour the phone status dot; the badge text stays as its label.
                  <td className={tx.status ? 'tx-ok' : 'tx-bad'}>
                    <Badge variant={tx.status ? 'success' : 'fail'}>
                      {tx.status ? 'Success' : 'Failed'}
                    </Badge>
                  </td>
                )
              )}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  )
}
