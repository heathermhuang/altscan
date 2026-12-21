/**
 * POST /api/v1/webhooks/{id}/rotate: a new secret for a webhook, the old one void at once (2026-12-20 audit, finding 8).
 * Sealing a key does not revoke copies taken before it was sealed, so an owner needs a way to replace it. The database
 * is faked; nothing here reaches it.
 */
import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openSigningKey } from '@altscan/db'

const h = vi.hoisted(() => ({
  sets: [] as Array<Record<string, unknown>>,
  updated: [{ id: 7 }] as Array<{ id: number }>,
  owner: { ok: true } as { ok: boolean; status?: number; error?: string },
}))

vi.mock('@/lib/api-auth', () => ({
  authRequest: async () => ({ ok: true, limited: false }),
  authFailure: () => new Response(null, { status: 429 }),
  requireApiKeyOwner: async () => h.owner,
}))
vi.mock('@/lib/db', async () => {
  const { schema } = await import('@altscan/db')
  const db = {
    update: () => ({ set: (v: Record<string, unknown>) => { h.sets.push(v); return { where: () => ({ returning: async () => h.updated }) } } }),
  }
  return { schema, db }
})

const OWNER = '0x' + 'a'.repeat(40)
const KEY = 'cd'.repeat(32)
const signingKeyOf = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex')

async function rotate(id = '7', owner: string | null = OWNER) {
  const { POST } = await import('./route')
  const q = owner === null ? '' : `?ownerAddress=${owner}`
  return POST(new Request(`http://x/api/v1/webhooks/${id}/rotate${q}`, { method: 'POST' }), { params: Promise.resolve({ id }) })
}

beforeEach(() => { h.sets.length = 0; h.updated = [{ id: 7 }]; h.owner = { ok: true } })
afterEach(() => { delete process.env.WEBHOOK_SECRET_KEY; vi.restoreAllMocks() })

describe('POST /api/v1/webhooks/{id}/rotate', () => {
  it('with WEBHOOK_SECRET_KEY, stores only the new key, sealed, and returns the new secret once', async () => {
    process.env.WEBHOOK_SECRET_KEY = KEY
    const res = await rotate()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.id).toBe(7)
    expect(body.secret).toMatch(/^[0-9a-f]{64}$/)
    expect(h.sets).toHaveLength(1)
    expect(h.sets[0].secret).toBeNull()
    expect(openSigningKey(h.sets[0].secretEnc as string, Buffer.from(KEY, 'hex'), 7)).toBe(signingKeyOf(body.secret))
  })

  it('without the key, stores the new key in plaintext and clears any sealed old one, for the indexer to seal', async () => {
    const res = await rotate()
    const { secret } = await res.json()
    expect(h.sets[0]).toEqual({ secret: signingKeyOf(secret), secretEnc: null })
  })

  it('gives a different secret every time', async () => {
    const a = (await (await rotate()).json()).secret
    const b = (await (await rotate()).json()).secret
    expect(a).not.toBe(b)
  })

  it('refuses with 503 and changes nothing when WEBHOOK_SECRET_KEY is malformed', async () => {
    process.env.WEBHOOK_SECRET_KEY = 'not-a-key'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await rotate()).status).toBe(503)
    expect(h.sets).toEqual([])
  })

  it("404s a webhook that is not the owner's, or does not exist", async () => {
    h.updated = []
    expect((await rotate()).status).toBe(404)
  })

  it("passes on the owner check's refusal and changes nothing", async () => {
    h.owner = { ok: false, status: 403, error: 'API key does not belong to ownerAddress' }
    expect((await rotate()).status).toBe(403)
    expect(h.sets).toEqual([])
  })

  it.each([['an invalid id', 'abc', OWNER], ['no ownerAddress', '7', null], ['a malformed ownerAddress', '7', '0x123']])(
    'refuses %s with 400', async (_n, id, owner) => {
      expect((await rotate(id, owner)).status).toBe(400)
      expect(h.sets).toEqual([])
    })
})
