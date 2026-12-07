import { NextResponse } from 'next/server'
import { chainConfig } from '@/lib/chain'
import { site } from '@/lib/site-identity'

const SECURITY_TXT = `Contact: mailto:bnbscan@mdt.io
Contact: https://github.com/heathermhuang/altscan/security/advisories
Expires: 2027-12-31T23:59:59.000Z
Preferred-Languages: en
Canonical: https://${chainConfig.domain}/.well-known/security.txt
Policy: https://github.com/heathermhuang/altscan/security/policy

# ${chainConfig.brandDomain} — ${chainConfig.tagline}
# Maintained by Measurable Data Token (MDT)
# https://www.coingecko.com/en/coins/measurable-data-token
`

export async function GET() {
  // The contacts above are the hosted sites' maintainers. A self-hosted copy has its own, which this code
  // does not know, so it publishes no security.txt rather than send reports to someone else.
  if (site.selfHosted) return new NextResponse('Not found', { status: 404 })
  return new NextResponse(SECURITY_TXT, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    },
  })
}
