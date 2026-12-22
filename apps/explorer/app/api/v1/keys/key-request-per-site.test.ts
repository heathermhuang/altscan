import { afterEach, describe, expect, it, vi } from 'vitest'
import { Wallet } from 'ethers'

// 2026-12-20 audit, finding 6: both explorers asked for the same signed message, so a signature given to one could
// mint a key for that wallet on the other. Each site's message now names the site. BNBScan's is the one it always was.
vi.mock('@/lib/api-rate-limit', () => ({
  checkIpRateLimit: async () => true, checkRateLimit: async () => true, clientIpBucket: () => 'x',
  rateLimitResponse: () => new Response(null, { status: 429 }),
}))
vi.mock('@/lib/api-auth', () => ({ authRequest: vi.fn(), authFailure: vi.fn(), requireApiKeyOwner: async () => ({ ok: true }) }))
vi.mock('@/lib/db', () => ({ db: {}, schema: {} }))
vi.mock('@/lib/api-key-mint', () => ({ mintApiKey: async () => ({ ok: true, id: 1 }) }))

const wallet = Wallet.createRandom()
const onChain = (chain: string) => { vi.resetModules(); vi.stubEnv('CHAIN', chain) }
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules() })

/** Every string in a page's element tree. The pages are sync server components, so nothing is rendered. */
function strings(node: unknown): string {
  if (typeof node === 'string') return node + '\n'
  if (!node || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(strings).join('')
  return Object.values('props' in node ? (node.props as object) : node).map(strings).join('')
}

async function mint(chain: string, site: string) {
  onChain(chain)
  const { POST } = await import('./route')
  const timestamp = Date.now()
  const signature = await wallet.signMessage(`${site} API Key Request\nAddress: ${wallet.address.toLowerCase()}\nTimestamp: ${timestamp}`)
  const res = await POST(new Request('http://x/api/v1/keys', {
    method: 'POST', body: JSON.stringify({ ownerAddress: wallet.address, signature, timestamp }),
  }))
  return { status: res.status, body: await res.json() }
}

describe('the key-request message names the site', () => {
  it.each([['bnb', 'BNBScan'], ['eth', 'EthScan']])('%s mints on its own message', async (chain, site) => {
    expect((await mint(chain, site)).status).toBe(201)
  })

  it.each([['bnb', 'EthScan', 'BNBScan'], ['eth', 'BNBScan', 'EthScan']])(
    '%s refuses a signature made for %s, and says what to sign', async (chain, other, own) => {
      const { status, body } = await mint(chain, other)
      expect(status).toBe(403)
      expect(body.error).toContain(`"${own} API Key Request"`)
    })

  it.each([['bnb', 'BNBScan', 'EthScan'], ['eth', 'EthScan', 'BNBScan']])('%s documents its own message everywhere', async (chain, own, other) => {
    onChain(chain)
    const docs = [
      await (await (await import('@/app/auth.md/route')).GET()).text(),
      strings((await import('@/app/developer/page')).default()),
      strings((await import('@/app/api-docs/page')).default()),
    ]
    for (const doc of docs) {
      expect(doc).toContain(`${own} API Key Request`)
      expect(doc).not.toContain(`${other} API Key Request`)
    }
  })
})
