import Link from 'next/link'
import { ListAddressLink, type ListAddress } from '@/components/ui/ListAddressLink'
import { timeAgo } from '@/lib/time-ago'

export interface WhaleRowView {
  key: string
  hash: string
  hashText: string
  from: ListAddress
  /** null for a contract creation. */
  to: ListAddress | null
  /** "1,234.56". */
  amount: string
  symbol: string
  /** "≈ $1.2M", or "no price". */
  usd: string
  /** The transfer's time, ms. */
  t: number
  /** `timeAgo` at render on the server, for a first client render that matches the HTML. */
  ago: string
}

/**
 * A ranking on /whales: `at` is when it was taken (ms), `degraded` that one of its two halves failed. What
 * /api/whales returns.
 */
export interface LiveWhales { at: number; degraded: boolean; rows: WhaleRowView[] }

/**
 * /whales's table, with its partial-results note. `now` (ms) re-derives each row's age; without it rows show the age
 * they were rendered with.
 */
export function WhalesTableView({ data, caption, now = null }: { data: LiveWhales; caption: string; now?: number | null }) {
  const { rows, degraded } = data
  return (
    <>
      {degraded && rows.length > 0 && (
        <p className="mb-3 rounded-xl border border-hair border-l-[3px] border-l-warn bg-card px-4 py-3 text-sm text-ink2">
          Showing partial results — one data source is unavailable.
        </p>
      )}

      <div className="bg-card rounded-xl border border-hair overflow-hidden">
        <div className="overflow-x-auto">
        <table className="dt">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" className="hidden sm:table-cell">Age</th>
              <th scope="col">Tx Hash</th>
              <th scope="col">From</th>
              <th scope="col" className="hidden sm:table-cell">To</th>
              <th scope="col" className="text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(w => (
              <tr key={w.key}>
                <td className="text-mut whitespace-nowrap hidden sm:table-cell">
                  {now === null ? w.ago : timeAgo(new Date(w.t), now)}
                </td>
                <td className="whitespace-nowrap">
                  <Link href={`/tx/${w.hash}`} prefetch={false} className="text-acc-ink hover:underline">
                    {w.hashText}
                  </Link>
                </td>
                <td>
                  <ListAddressLink a={w.from} />
                </td>
                <td className="hidden sm:table-cell">
                  {w.to ? (
                    <ListAddressLink a={w.to} />
                  ) : (
                    <span className="text-mut">Contract Create</span>
                  )}
                </td>
                <td className="font-semibold text-right">
                  {w.amount}{' '}
                  <span className="text-mut font-normal text-xs">{w.symbol}</span>
                  <span className="block whitespace-nowrap text-mut font-normal text-xs">{w.usd}</span>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="py-8 text-center font-sans">
                  {degraded ? (
                    <>
                      <p className="text-ink2">Couldn&rsquo;t load whale transfers right now.</p>
                      <p className="text-mut text-xs mt-1">This is a problem on our side, not an empty market. Try again shortly.</p>
                    </>
                  ) : (
                    <p className="text-mut">No large transfers found for this time period.</p>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </div>
    </>
  )
}
