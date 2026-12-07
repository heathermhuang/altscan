import { shortenAddress, toChecksumAddress } from '@/lib/address-display'
import { getAddressLabel } from '@/lib/known-addresses'
import type { ListAddress } from '@/components/ui/ListAddressLink'

/** An address as AddressLink shows it in a list: its label, else the short checksummed form, the full one on hover. */
export function listAddress(address: string): ListAddress {
  const label = getAddressLabel(address)
  return { href: `/address/${address.toLowerCase()}`, text: label ?? shortenAddress(address), title: toChecksumAddress(address), mono: !label }
}
