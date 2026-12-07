import { formatNativeToken, safeBigInt, timeAgo } from './format'
import { shortHash, shortenAddress } from './address-display'
import { getAddressLabel } from './known-addresses'
import { chainConfig } from './chain'
import type { TxRowView } from '@/components/transactions/TxTableView'

/** What a transaction row needs from a `transactions` row (or an RPC-built one). */
export interface TxRowSource {
  hash: string
  fromAddress: string
  toAddress: string | null
  value: string | null
  status?: boolean | null
  timestamp: Date
}

/** An address as AddressLink shows it in a list (`plain`, short): its label, else the short checksummed form. */
function addressView(address: string): TxRowView['from'] {
  return { href: `/address/${address.toLowerCase()}`, text: getAddressLabel(address) ?? shortenAddress(address) }
}

/** A transaction formatted for TxTableView, on the server (ethers and the address book stay here). */
export function toTxRowView(tx: TxRowSource, now: number = Date.now()): TxRowView {
  const date = new Date(tx.timestamp)
  return {
    hash: tx.hash,
    hashText: shortHash(tx.hash),
    t: Math.floor(date.getTime() / 1000),
    ago: timeAgo(date, now),
    from: addressView(tx.fromAddress),
    to: tx.toAddress ? addressView(tx.toAddress) : null,
    value: `${formatNativeToken(safeBigInt(tx.value))} ${chainConfig.currency}`,
    status: tx.status ?? null,
  }
}
