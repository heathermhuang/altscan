/**
 * The sitewide Content-Security-Policy (2026-12-20 audit, finding 28). `base-uri` and `form-action` do not fall back to
 * default-src, so without them an injected <base> could redirect every relative script and link, and an injected form
 * could post to any host.
 */
import { describe, expect, it } from 'vitest'
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match'
import nextConfig from './next.config.mjs'

type Rule = { source: string; headers: { key: string; value: string }[] }

/** The policies Next sets from the config for a path. */
async function policies(path: string): Promise<string[]> {
  const rules = (await nextConfig.headers!()) as Rule[]
  return rules.filter((r) => getPathMatch(r.source, { strict: true, removeUnnamedParams: true })(path))
    .flatMap((r) => r.headers).filter((x) => x.key === 'Content-Security-Policy').map((x) => x.value)
}

describe('sitewide Content-Security-Policy', () => {
  it.each(['/', '/tx/0x1', '/token', '/api/v1/stats', '/oauth/authorize.js', '/oauth/token', '/oauth/authorize/x'])(
    '%s gets one policy that pins base-uri and form-action', async (path) => {
      const found = await policies(path)
      expect(found).toHaveLength(1)
      expect(found[0]).toMatch(/; base-uri 'none'(;|$)/)
      expect(found[0]).toMatch(/; form-action 'self'(;|$)/)
    })

  // Next drops a route's own header when the config already set it. The sign-in page's form ends in a redirect to the
  // client's site, which browsers check against form-action, so 'self' alone would block every sign-in.
  it('leaves /oauth/authorize to the policy that page sends itself', async () => {
    expect(await policies('/oauth/authorize')).toEqual([])
  })
})
