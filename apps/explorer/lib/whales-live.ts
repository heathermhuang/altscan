import { formatCompactUsd, formatTokenAmount, timeAgo } from '@/lib/format'
import { shortHash } from '@/lib/address-display'
import { listAddress } from '@/lib/list-address'
import { chainConfig } from '@/lib/chain'
import type { fetchWhales } from '@/lib/whales'
import type { LiveWhales } from '@/components/whales/WhalesTableView'

// /whales's table in the form components/whales/WhalesTableView.tsx draws it. Built here for the page's render and
// each /api/whales answer, both from the same cached ranking (lib/whales.ts), so the two cannot format a row
// differently. The checksums and address labels stay on the server.

export function liveWhalesFrom({ rows, degraded, at }: Awaited<ReturnType<typeof fetchWhales>>, now = Date.now()): LiveWhales {
  return {
    at,
    degraded,
    rows: rows.map((w, i) => {
      const date = new Date(w.timestamp)
      return {
        key: `${w.hash}-${w.transferType}-${i}`,
        hash: w.hash,
        hashText: shortHash(w.hash),
        from: listAddress(w.fromAddress),
        to: w.toAddress ? listAddress(w.toAddress) : null,
        // w.decimals is resolved from the token's contract address (6 for ETH's stablecoins, 18 elsewhere).
        amount: formatTokenAmount(w.value, w.decimals, 2),
        symbol: w.tokenSymbol ?? chainConfig.currency,
        usd: w.usd === null ? 'no price' : `≈ ${formatCompactUsd(w.usd)}`,
        t: date.getTime(),
        ago: timeAgo(date, now),
      }
    }),
  }
}
