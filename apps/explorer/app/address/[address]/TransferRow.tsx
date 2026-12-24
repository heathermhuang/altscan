import Link from 'next/link'
import type { schema } from '@/lib/db'
import { formatNumber, formatTokenAmount, tokenText } from '@/lib/format'
import { shortHash } from '@/lib/address-display'
import { AddressLink } from '@/components/ui/AddressLink'
import { LinkInName } from '@/components/ui/LinkInName'
import { LookalikeBadge } from '@/components/ui/LookalikeBadge'
import { lookalikeOf } from '@/lib/lookalike'
import { chainConfig } from '@/lib/chain'

export type TransferTokenInfo = { name: string; symbol: string; decimals: number }

type Transfer = Pick<typeof schema.tokenTransfers.$inferSelect, 'txHash' | 'blockNumber' | 'fromAddress' | 'toAddress' | 'tokenAddress' | 'value'>

/** One row of the address page's Transfers tab (the server render; TransfersLazy has its own for the provider's rows). */
export function TransferRow({ t, addr, info }: { t: Transfer; addr: string; info: TransferTokenInfo | undefined }) {
  // A symbol or name that reads as a URL or handle (lib/link-in-name) keeps its text in the Token cell, badged, and is
  // named by the token's short address after the amount. Flagged rows only: an unflagged cell is the bare link.
  const text = tokenText(info?.symbol, info?.name, t.tokenAddress)
  // A token passing for a well-known one (lib/lookalike) is badged too: the cell prints the sanitised symbol, which can read as USDT.
  const lookalike = lookalikeOf({ address: t.tokenAddress, symbol: info?.symbol, name: info?.name }, chainConfig.key)
  const token = (
    <Link
      href={`/token/${t.tokenAddress}`}
      className={text.linkLike || lookalike ? 'text-acc-ink hover:underline font-medium' : 'text-acc-ink hover:underline'}
    >
      {text.name}
    </Link>
  )
  return (
    <tr className="hover:bg-canvas transition-colors">
      <td className="px-3 sm:px-4 py-2 font-mono text-[13px]">
        <Link href={`/tx/${t.txHash}`} prefetch={false} className="text-acc-ink hover:underline">
          {shortHash(t.txHash)}
        </Link>
      </td>
      <td className="px-3 sm:px-4 py-2 font-mono text-[13px] text-mut">{formatNumber(t.blockNumber)}</td>
      <td className="px-3 sm:px-4 py-2 font-mono text-[13px]">
        <AddressLink address={t.fromAddress} self={t.fromAddress.toLowerCase() === addr} />
      </td>
      <td className="px-3 sm:px-4 py-2 font-mono text-[13px]">
        <AddressLink address={t.toAddress} self={t.toAddress.toLowerCase() === addr} />
      </td>
      <td className="px-3 sm:px-4 py-2 font-mono text-[13px]">
        {text.linkLike || lookalike ? <>{token}{text.linkLike && <LinkInName className="ml-2" />}{lookalike && <LookalikeBadge lookalike={lookalike} className="ml-2" />}</> : token}
      </td>
      <td className="px-3 sm:px-4 py-2 font-mono text-[13px]">
        {(() => {
          const decimals = info?.decimals ?? 0
          const raw = t.value ?? '0'
          if (decimals > 0) {
            return <span title={formatTokenAmount(raw, decimals)}>{formatTokenAmount(raw, decimals, 6)}</span>
          }
          return raw.slice(0, 12)
        })()}
        {text.symbol ? ` ${text.symbol}` : ''}
      </td>
    </tr>
  )
}
