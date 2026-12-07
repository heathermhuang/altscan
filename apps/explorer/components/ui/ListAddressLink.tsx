import Link from 'next/link'

/** An address as AddressLink draws it in a list, worked out on the server (lib/list-address.ts) for a view a client list can draw. */
export interface ListAddress { href: string; text: string; title: string; mono: boolean }

/** AddressLink's markup, from a ListAddress: it never prefetches (the edge challenges /address/). */
export function ListAddressLink({ a }: { a: ListAddress }) {
  return (
    <Link href={a.href} prefetch={false} title={a.title} className={`text-acc-ink hover:underline ${a.mono ? 'font-mono' : ''} `}>
      {a.text}
    </Link>
  )
}
