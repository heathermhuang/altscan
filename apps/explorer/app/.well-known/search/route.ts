import { db } from '@/lib/db'
import { chainConfig } from '@/lib/chain'
import { classifyQuery } from '@/lib/search-route'
import { exactMatchQuery, searchCandidatesQuery } from '@/lib/token-suggest'
import { rankTokenMatches, SEARCH_CANDIDATE_LIMIT, SEARCH_EXACT_LIMIT } from '@/lib/token-search-rank'
import { lookalikeOf } from '@/lib/lookalike'
import { anyLinkLike } from '@/lib/link-in-name'
import { tokenTypeLabel } from '@/lib/token-type-label'
import { checkRateLimit, clientIpBucket, isAltscanService } from '@/lib/api-rate-limit'
import { matchSitePages, renderAgentSearch, type AgentSearchResult } from '@/lib/agent-search'
import { swallow } from '@/lib/observability'

// An API-style route may be dynamic; a page may not (AGENTS.md: ISR only).
export const dynamic = 'force-dynamic'

/** altscan.io's whole search traffic, per explorer; its Worker allows each of its callers 30 a minute. */
const ALTSCAN_SEARCH_PER_MINUTE = 600

function markdown(body: string, status: number, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/markdown; charset=utf-8', ...extra },
  })
}

/**
 * GET /.well-known/search?q= — Search for Agents (lib/agent-search.ts). The same lookups as /search:
 * a block number, a tx hash or an address is answered without the database; anything else is matched
 * against the explorer's own pages and searched as a token name or symbol, ranked exactly as /search ranks it.
 */
export async function GET(request: Request) {
  const { kind, q } = classifyQuery(new URL(request.url).searchParams.get('q') ?? '')
  if (!q) {
    return markdown(
      `# Missing query\n\nCall \`GET https://${chainConfig.domain}/.well-known/search?q={query}\` with a block number, a transaction hash, an address, a token name or symbol, or words naming one of the explorer's pages.\n`,
      400,
      { 'Cache-Control': 'public, max-age=3600' },
    )
  }
  if (kind !== 'text') return markdown(renderAgentSearch({ kind, q }), 200, { 'Cache-Control': 'public, max-age=300' })

  const pages = matchSitePages(q)
  // /search needs two characters too: one matches nearly every token.
  if (q.length < 2) {
    const none: AgentSearchResult = { kind: 'text', q, pages, tokens: [], typeLabel: () => '' }
    return markdown(renderAgentSearch(none), 200, { 'Cache-Control': 'public, max-age=300' })
  }

  // Its own bucket, like the typeahead's: agents searching must not use up the /api/v1 budget. altscan.io's
  // search (apps/altscan-site/src/lib/search.ts) calls from Cloudflare's shared Worker address, limits its own
  // callers per IP, and proves itself with the service token, so it gets one capped bucket of its own.
  const service = isAltscanService(request.headers)
  const bucket = service ? 'service:altscan-search' : `agent-search:${clientIpBucket(request.headers)}`
  if (!(await checkRateLimit(bucket, service ? ALTSCAN_SEARCH_PER_MINUTE : undefined))) {
    return markdown('# Rate limit exceeded\n\nRetry in a minute.\n', 429, { 'Retry-After': '60', 'Cache-Control': 'no-store' })
  }

  try {
    const [byHolders, exact] = await Promise.all([
      searchCandidatesQuery(db, q, SEARCH_CANDIDATE_LIMIT),
      exactMatchQuery(db, q.toLowerCase(), SEARCH_EXACT_LIMIT),
    ])
    const seen = new Set<string>()
    const candidates = [...byHolders, ...exact].filter((t) => !seen.has(t.address) && seen.add(t.address))
    const ranked = rankTokenMatches(candidates, q, (t) => lookalikeOf(t, chainConfig.key) !== null)
    const tokens = ranked.map((t) => ({
      address: t.address,
      name: t.name,
      symbol: t.symbol,
      type: t.type,
      holderCount: t.holderCount,
      lookalike: lookalikeOf(t, chainConfig.key),
      linkInName: anyLinkLike(t.name, t.symbol),
    }))
    const body = renderAgentSearch({ kind: 'text', q, pages, tokens, typeLabel: (type) => tokenTypeLabel(type, chainConfig.tokenStandard) })
    return markdown(body, 200, { 'Cache-Control': 'public, max-age=300' })
  } catch (e) {
    swallow('agent-search', e)
    return markdown('# Search unavailable\n\nThe token index could not be read. Retry shortly.\n', 503, { 'Retry-After': '30', 'Cache-Control': 'no-store' })
  }
}
