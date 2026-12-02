import assert from 'node:assert';
import { matchPages, searchFrontMatter, searchResponse, SEARCH_ADVERT, type Upstream } from '../src/lib/search.ts';
import { homeResponse } from '../src/lib/home.ts';

let passed = 0;
async function t(name: string, fn: () => void | Promise<void>) { await fn(); passed++; console.log('ok -', name); }

const md = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/markdown; charset=utf-8' } });
const EXPLORER = (host: string) => `# Search results for: "usdt"\n\n## Tokens\n\n### 1. Tether USD (USDT)\n\n- Page: https://${host}/token/0x1\n`;

function upstreamOf(answer: (url: URL) => Response | Promise<Response>) {
  const calls: string[] = [];
  const fn: Upstream = async (url) => { calls.push(url); return answer(new URL(url)); };
  return { fn, calls };
}
const search = (qs: string, up: Upstream) => searchResponse(new Request(`https://altscan.io/.well-known/search${qs}`), up);

await t('asks both explorers and nests each answer under its chain', async () => {
  const up = upstreamOf((u) => md(EXPLORER(u.host)));
  const res = await search('?q=usdt', up.fn);
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.deepEqual(up.calls.sort(), ['https://bnbscan.com/.well-known/search?q=usdt', 'https://ethscan.io/.well-known/search?q=usdt']);
  assert.ok(body.startsWith('# Search results for: "usdt"\n'));
  // One top heading: the explorers' own drop out, theirs move one level down.
  assert.equal(body.split('\n').filter((l) => /^# /.test(l)).length, 1);
  assert.ok(body.includes('## BNB Chain: BNBScan (bnbscan.com)'));
  assert.ok(body.includes('### Tokens') && body.includes('#### 1. Tether USD (USDT)'));
  assert.ok(body.indexOf('bnbscan.com/token') < body.indexOf('ethscan.io/token'));
});

await t('the query is URL-encoded on the way out', async () => {
  const up = upstreamOf(() => md('# Search results for: "x"\n'));
  await search('?q=a%26b%20c', up.fn);
  assert.ok(up.calls.every((c) => c.endsWith('?q=a%26b%20c')));
});

await t('one explorer down: the other still answers, the gap is named', async () => {
  const up = upstreamOf((u) => (u.host === 'ethscan.io' ? md('# Rate limit exceeded\n', 429) : md(EXPLORER(u.host))));
  const res = await search('?q=usdt', up.fn);
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.ok(body.includes('bnbscan.com/token'));
  assert.ok(body.includes('EthScan did not answer'));
});

await t('a body that fails after the headers costs only that explorer\'s section', async () => {
  const broken = new ReadableStream({ pull(c) { c.error(new DOMException('timed out', 'TimeoutError')); } });
  const up = upstreamOf((u) => (u.host === 'ethscan.io'
    ? new Response(broken, { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
    : md(EXPLORER(u.host))));
  const res = await search('?q=usdt', up.fn);
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.ok(body.includes('bnbscan.com/token'));
  assert.ok(body.includes('EthScan did not answer'));
});

await t('an HTML error page is not passed through as results', async () => {
  const up = upstreamOf(() => new Response('# Search results for: x\n<html>', { headers: { 'content-type': 'text/html' } }));
  const res = await search('?q=usdt', up.fn);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('retry-after'), '30');
});

await t('both explorers down, no page matched: 503 with Retry-After', async () => {
  const res = await search('?q=usdt', async () => { throw new DOMException('timed out', 'TimeoutError'); });
  assert.equal(res.status, 503);
});

await t('this site\'s pages match by keyword, even with both explorers down', async () => {
  const res = await search('?q=changelog', async () => { throw new Error('down'); });
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.ok(body.includes('(https://altscan.io/changelog)'));
  assert.deepEqual(matchPages('usdt'), []);
});

await t('a missing query is a 400 in Markdown', async () => {
  const res = await search('', async () => md(''));
  assert.equal(res.status, 400);
  assert.ok((await res.text()).startsWith('# Missing query'));
});

await t('a hostile query adds no heading, link or code to the answer', async () => {
  const hostile = 'x`\n\n# Injected\n[click](https://evil.example/)';
  const res = await search(`?q=${encodeURIComponent(hostile)}`, async () => md('# Search results for: "x"\n'));
  const body = await res.text();
  assert.ok(!/^# Injected/m.test(body));
  assert.ok(!body.includes('[click]'));
  assert.equal(body.split('\n').filter((l) => l.startsWith('#')).length, 3); // ours + the two chain sections
});

await t('advert: front-matter and meta carry the same endpoint', () => {
  const fm = searchFrontMatter();
  assert.ok(fm.startsWith('---\nagent:\n'));
  assert.ok(fm.includes(`endpoint: "${SEARCH_ADVERT.endpoint}"`));
  assert.equal(SEARCH_ADVERT.endpoint, 'https://altscan.io/.well-known/search?q={query}');
});

await t('the homepage\'s Markdown opens with the front-matter; its HTML is untouched', async () => {
  const assets = { fetch: async () => new Response('# Altscan\n', { headers: { 'content-type': 'text/plain', etag: '"x"' } }) };
  const mdRes = await homeResponse(new Request('https://altscan.io/', { headers: { accept: 'text/markdown' } }), assets);
  assert.equal(await mdRes.text(), searchFrontMatter() + '# Altscan\n');
  assert.equal(mdRes.headers.get('etag'), null);
  const html = await homeResponse(new Request('https://altscan.io/', { headers: { accept: 'text/html' } }), assets);
  assert.equal(await html.text(), '# Altscan\n');
});

console.log(`\n${passed} passed`);
