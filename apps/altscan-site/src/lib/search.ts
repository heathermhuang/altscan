// Search for Agents (https://developers.cloudflare.com/ai-search/how-to/search-for-agents/) on altscan.io.
// The site itself is two pages, so GET /.well-known/search?q= asks both explorers' own endpoints
// (apps/explorer/app/.well-known/search) and returns their answers under one heading, one section per chain,
// plus this site's pages when the query names them. Advertised in <head> (layouts/Base.astro) and in the
// front-matter of the homepage's Markdown (lib/home.ts).
import { products, type Product } from '../data/products';

export const SEARCH_PATH = '/.well-known/search';

export const SEARCH_ADVERT = {
  instructions:
    'Use this search API to look up blocks (by number), transactions (by hash), addresses and tokens (by name or symbol) on both Altscan explorers, BNBScan (BNB Chain) and EthScan (Ethereum), in one request, instead of crawling individual pages. Results are returned in Markdown.',
  endpoint: `https://altscan.io${SEARCH_PATH}?q={query}`,
  method: 'GET',
  documentation: 'https://developers.cloudflare.com/ai-search/how-to/search-for-agents/',
} as const;

export function searchFrontMatter(): string {
  const a = SEARCH_ADVERT;
  return [
    '---',
    'agent:',
    `  instructions: ${JSON.stringify(a.instructions)}`,
    `  endpoint: ${JSON.stringify(a.endpoint)}`,
    `  method: ${JSON.stringify(a.method)}`,
    `  documentation: ${JSON.stringify(a.documentation)}`,
    '---',
    '',
  ].join('\n');
}

/** Longest query looked at, as on the explorers. */
const MAX_QUERY = 200;
/** Most of one explorer's answer kept; its ten token results run to ~4 KB. */
const MAX_SECTION = 16_000;

const PAGES = [
  { path: '/', title: 'Altscan: the explorers and the platform', about: 'altscan home explorers chains platform open source agpl status mcp api' },
  { path: '/changelog', title: 'Changelog', about: 'changelog changes releases release notes history updates' },
];

/** Pages one of whose words starts with a query word of three or more letters. */
export function matchPages(q: string) {
  const words = q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  return PAGES.filter((p) => {
    const hay = `${p.title} ${p.about}`.toLowerCase().split(/[^a-z0-9]+/);
    return words.some((w) => hay.some((h) => h.startsWith(w)));
  });
}

/** The caller's text, made safe to echo in Markdown: one line, capped, link/code/heading characters escaped. */
function mdText(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>|~#]/g, '\\$&');
}

const markdown = (body: string, status: number, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'content-type': 'text/markdown; charset=utf-8', ...headers } });

export type Upstream = (url: string) => Promise<Response>;

/**
 * One explorer's answer as a section of ours: its own "# Search results for" line dropped and every heading
 * one level deeper, so the chain is the section. Null when it did not answer with Markdown results.
 */
async function explorerSection(p: Product, q: string, upstream: Upstream): Promise<string | null> {
  let text: string;
  try {
    const res = await upstream(`${p.url}${SEARCH_PATH}?q=${encodeURIComponent(q)}`);
    if (res.status !== 200 || !(res.headers.get('content-type') ?? '').startsWith('text/markdown')) return null;
    // Inside the try: a body that stalls past the deadline or drops after the headers must cost only this section.
    text = await res.text();
  } catch {
    return null;
  }
  const lines = text.slice(0, MAX_SECTION).split('\n');
  if (!lines[0]?.startsWith('# Search results for:')) return null;
  return lines.slice(1).map((l) => (l.startsWith('#') ? `#${l}` : l)).join('\n').trim();
}

export async function searchResponse(request: Request, upstream: Upstream): Promise<Response> {
  const q = (new URL(request.url).searchParams.get('q') ?? '').slice(0, MAX_QUERY).trim();
  if (!q) {
    return markdown(
      `# Missing query\n\nCall \`GET ${SEARCH_ADVERT.endpoint}\` with a block number, a transaction hash, an address, or a token name or symbol.\n`,
      400,
      { 'cache-control': 'public, max-age=3600' },
    );
  }

  const pages = matchPages(q);
  const sections = await Promise.all(products.map((p) => explorerSection(p, q, upstream)));
  if (pages.length === 0 && sections.every((s) => s === null)) {
    return markdown('# Search unavailable\n\nNeither explorer answered. Retry shortly.\n', 503, { 'retry-after': '30', 'cache-control': 'no-store' });
  }

  const lines = [`# Search results for: "${mdText(q)}"`, ''];
  if (pages.length > 0) {
    lines.push('## altscan.io', '');
    for (const p of pages) lines.push(`- [${p.title}](https://altscan.io${p.path})`);
    lines.push('');
  }
  products.forEach((p, i) => {
    lines.push(`## ${p.chain}: ${p.brand} (${p.domain})`, '', sections[i] ?? `${p.brand} did not answer. Try ${p.url}${SEARCH_PATH}?q=${encodeURIComponent(q)} directly.`, '');
  });
  return markdown(lines.join('\n'), 200, { 'cache-control': 'public, max-age=60' });
}
