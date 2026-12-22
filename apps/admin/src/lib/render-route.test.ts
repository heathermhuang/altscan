import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role } from './rbac'

// Raw Render bodies name the repo, build commands, account id and commit messages. Render is stubbed.
vi.mock('cloudflare:workers', () => ({ env: { RENDER_API_KEY: 'test-key' } }))
vi.mock('./db', () => ({ getExplorer: async () => ({ id: 'bnb', renderWebId: 'srv-web', renderIndexerId: null }) }))
import { GET } from '../pages/api/x/[id]/render.json'

const render = vi.fn(async () => Response.json({ ownerId: 'tea-owner' }))
beforeEach(() => { render.mockClear(); vi.stubGlobal('fetch', render) })
afterEach(() => { vi.unstubAllGlobals() })

const get = (role: Role) =>
  GET({ params: { id: 'bnb' }, locals: { member: { role, tenantId: 't', email: 'm@example.test' } } } as never) as Promise<Response>

describe('GET /api/x/:id/render.json', () => {
  it('refuses a viewer without asking Render', async () => {
    const res = await get('viewer')
    expect(res.status).toBe(403)
    expect(await res.text()).not.toContain('tea-owner')
    expect(render).not.toHaveBeenCalled()
  })

  it.each(['owner', 'admin'] as const)('still answers an %s', async (role) => {
    const res = await get(role)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ services: [{ service: 'web', info: { ownerId: 'tea-owner' } }] })
  })
})
