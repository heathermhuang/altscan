/**
 * Every GET that answers differently for a credential must tell shared caches not to keep it (2026-12-20 audit,
 * finding 10): Next adds no Cache-Control to a dynamic route handler, so a CDN rule that caches /api/* could serve one
 * owner's keys, webhooks or watchlist to someone else. The routes are found in the source, so a new one cannot be missed.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match'
// @ts-expect-error -- plain .mjs with no types
import nextConfig from './next.config.mjs'

type Rule = { source: string; headers: { key: string; value: string }[] }
const root = join(__dirname, 'app/api')
const AUTH = /\b(authRequest|requireApiKeyOwner|requireWatchOwner|isAdminRequest|refuseNonAdmin)\(/

const routes = (readdirSync(root, { recursive: true }) as string[])
  .filter((f) => f.endsWith('route.ts'))
  .map((f) => ({ path: '/api/' + f.replace(/\/?route\.ts$/, '').replace(/\[[^\]]+\]/g, '1'), src: readFileSync(join(root, f), 'utf8') }))
const authenticatedGets = routes.filter((r) => AUTH.test(r.src) && /export async function GET\b/.test(r.src)).map((r) => r.path)

/** Cache-Control as Next applies the config: the last matching rule wins. */
async function cacheControl(path: string): Promise<string | undefined> {
  const rules = (await nextConfig.headers()) as Rule[]
  return rules.filter((r) => getPathMatch(r.source, { strict: true, removeUnnamedParams: true })(path))
    .flatMap((r) => r.headers).filter((x) => x.key.toLowerCase() === 'cache-control').at(-1)?.value
}

describe('Cache-Control on authenticated API routes', () => {
  it('finds the routes it is meant to cover', () => {
    expect(authenticatedGets).toEqual(expect.arrayContaining([
      '/api/admin/settings', '/api/admin/settings/1/audit', '/api/health',
      '/api/v1/keys', '/api/v1/webhooks', '/api/v1/watch/addresses', '/api/v1/watch/events',
    ]))
  })

  it.each(authenticatedGets)('%s is no-store', async (path) => {
    expect(await cacheControl(path)).toBe('no-store')
  })

  it.each(['/api/blocks', '/api/whales', '/api/v1/blocks', '/api/v1/stats', '/tx/0x1', '/'])(
    '%s keeps its own caching', async (path) => { expect(await cacheControl(path)).toBeUndefined() })
})
