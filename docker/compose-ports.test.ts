import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8')

/** Every `- "…:<container port>"` mapping, with each ${VAR:-default} replaced from `env` or by its default. */
function publishedPorts(env: Record<string, string> = {}): string[] {
  return [...compose.matchAll(/^ +- "([^"]*:\d+)"$/gm)].map(([, mapping]) =>
    mapping.replace(/\$\{(\w+):-([^}]*)\}/g, (_, name: string, fallback: string) => env[name] || fallback))
}

// A client that reaches the explorer's port directly writes its own X-Forwarded-For, and so picks the IP
// that the rate limits and the denylist see. Docker's own iptables rules bypass ufw.
describe('docker-compose.yml published ports', () => {
  it('publishes every port on loopback only by default', () => {
    expect(publishedPorts()).toEqual(['127.0.0.1:5432:5432', '127.0.0.1:3000:3000'])
  })

  it('opens the explorer, and only the explorer, when EXPLORER_BIND says so', () => {
    expect(publishedPorts({ EXPLORER_BIND: '0.0.0.0', EXPLORER_PORT: '8080' }))
      .toEqual(['127.0.0.1:5432:5432', '0.0.0.0:8080:3000'])
  })
})
