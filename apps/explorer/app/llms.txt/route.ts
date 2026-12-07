import { NextResponse } from 'next/server'
import { chainConfig } from '@/lib/chain'
import { site } from '@/lib/site-identity'
import { WATCH_MAX_ADDRESSES } from '@/lib/watch-addresses'

// llms.txt (https://llmstxt.org/) — a site map for AI agents. Points at the
// machine-friendly surfaces that already exist (markdown mirrors, REST API,
// api-catalog, agent-skills index) so agents don't have to scrape HTML to
// learn what the site offers. Policy must stay consistent with
// app/robots.txt/route.ts + lib/bot-policy.ts.

export async function GET() {
  const BASE = `https://${chainConfig.domain}`

  const body = `# ${chainConfig.brandDomain}

> ${chainConfig.brandDomain} is an open, independent ${chainConfig.name} block explorer${site.maintainer ? `
> maintained by ${site.maintainer.name}` : ''}. Live blocks, transactions, tokens,
> DEX trades, gas prices, whale tracking, and a free public REST API.

Recent chain state is kept on a rolling multi-day window; older transactions and
blocks are served live from ${chainConfig.name} RPC on request. Token pages and
list/analytics pages are durable. The address API (\`/api/v1/addresses/{address}\`)
lists only indexed activity: when it returns \`historyComplete: false\`, the address
has older activity outside the index, so empty lists do not mean no activity.

## Machine-friendly access

- [Markdown mirrors](${BASE}/md): send \`Accept: text/markdown\` to /, /about,
  /developer, /api-docs, /tx/{hash}, /blocks/{number} to get markdown instead of HTML
- [REST API docs](${BASE}/api-docs): free public JSON API
${chainConfig.features.hasWalletWatch ? `- [Wallet watch](${BASE}/api-docs): a watchlist of up to ${WATCH_MAX_ADDRESSES} addresses and GET /api/v1/watch/events, a cursor feed of every native and token transfer they send or receive, live, within the retained window (at least the last 24 hours; each response gives the exact start)
` : ''}- [API catalog (RFC 9727)](${BASE}/.well-known/api-catalog)
- [Agent skills index](${BASE}/.well-known/agent-skills/index.json)
- [Sitemap](${BASE}/sitemap.xml)

## Key pages

- [Latest blocks](${BASE}/blocks) · [Latest transactions](${BASE}/txs)
- [Token directory](${BASE}/token): tokens ranked by holders, with transfers and market data
- [DEX trades](${BASE}/dex) · [Gas tracker](${BASE}/gas) · [Charts](${BASE}/charts) · [Whale tracker](${BASE}/whales)
- [About](${BASE}/about)

## Usage policy

- AI retrieval and citation of public chain data: allowed (Content-Signal: ai-input=yes)
- AI training on this site's content: not permitted (ai-train=no)
- High-volume access: use the REST API (${BASE}/api-docs), not HTML scraping — see ${BASE}/robots.txt

## Related

${chainConfig.peerUrl ? `- Sister explorer: ${chainConfig.peerUrl}
` : ''}- Platform: [Altscan](https://altscan.io) — the open-source engine behind this site (AGPL-3.0)
`

  return new NextResponse(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    },
  })
}
