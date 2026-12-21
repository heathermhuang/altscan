/**
 * The one way a webhook is POSTed: to a host whose every resolved address is public, over a socket that connects to
 * an address this module checked (2026-12-20 audit, finding 3).
 *
 * Checking with one DNS lookup and then letting fetch resolve the host again left a gap: a host could answer public
 * to the check and internal to the connection. Here the check runs inside the socket's own lookup, so the address
 * checked is the address connected to. node:https rather than fetch with an undici dispatcher, so this does not
 * depend on which undici the deployed Node bundles.
 */
import dns from 'node:dns/promises'
import https from 'node:https'
import net from 'node:net'

const V4 = new net.BlockList()
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) V4.addSubnet(a, p, 'ipv4')

// A separate list: Node matches an IPv4 address against IPv6 rules as its v4-mapped form, so one list holding
// ::ffff:0:0/96 would refuse every IPv4 address.
const V6 = new net.BlockList()
for (const [a, p] of [
  ['::', 128], ['::1', 128],
  // Translated and tunnelled forms (v4-mapped, NAT64, 6to4, Teredo and the rest of 2001::/23) are refused outright:
  // a public endpoint publishes plain A/AAAA records, and these are how an internal v4 address hides inside a v6 one.
  ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['2001::', 23],
  ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) V6.addSubnet(a, p, 'ipv6')

/** True only for a globally routable unicast address. Anything that does not parse is not public. */
export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return !V4.check(ip, 'ipv4')
  if (net.isIPv6(ip)) return !V6.check(ip, 'ipv6')
  return false
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address?: any, family?: number) => void

/** dns.lookup that refuses the whole answer if any address is not public. Usable as a socket's `lookup`. */
export function publicOnlyLookup(hostname: string, options: { all?: boolean }, callback: LookupCallback): void {
  dns.lookup(hostname, { all: true }).then((addrs) => {
    const bad = addrs.length === 0 ? '(no address)' : addrs.find((a) => !isPublicAddress(a.address))?.address
    if (bad) {
      const err: NodeJS.ErrnoException = new Error(`${hostname} resolves to ${bad}, which is not a public address`)
      err.code = 'EWEBHOOKADDR'
      return callback(err)
    }
    if (options.all) return callback(null, addrs)
    callback(null, addrs[0].address, addrs[0].family)
  }, (err) => callback(err))
}

/**
 * POST over https to a host that resolves only to public addresses, connecting to one of those addresses. Never
 * follows a redirect: a 3xx is just not ok. Resolves with `ok` as fetch's Response does, and rejects with code
 * EWEBHOOKADDR when the host resolves to anything that is not public.
 */
export function postPinned(
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
): Promise<{ ok: boolean }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = https.request(u, {
      method: init.method,
      headers: { ...init.headers, 'Content-Length': Buffer.byteLength(init.body) },
      lookup: publicOnlyLookup as never,
      signal: init.signal,
    }, (res) => {
      res.resume()
      const status = res.statusCode ?? 0
      resolve({ ok: status >= 200 && status < 300 })
    })
    req.on('error', reject)
    req.end(init.body)
  })
}
