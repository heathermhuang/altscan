import { expect, it, vi } from 'vitest'

// GET /api/v1/contracts/:address picks its columns by name, so a new one reaches callers only when it is listed.
const h = vi.hoisted(() => ({ row: {} as Record<string, unknown> }))
vi.mock('@/lib/db', async () => {
  const { schema } = await import('@altscan/db')
  return {
    schema,
    db: {
      select: (columns: Record<string, unknown>) => ({
        from: () => ({ where: () => ({ limit: async () => [Object.fromEntries(Object.keys(columns).map((k) => [k, h.row[k] ?? null]))] }) }),
      }),
    },
  }
})
vi.mock('@/lib/api-rate-limit', () => ({ checkIpRateLimit: async () => true, rateLimitResponse: () => new Response(null, { status: 429 }) }))

import { GET } from '@/app/api/v1/contracts/[address]/route'

it.each(['exact', 'partial', null])('answers verifyMatch %s as it is saved', async (verifyMatch) => {
  const address = '0x' + '1'.repeat(40)
  h.row = { address, verifySource: 'sourcify', verifyMatch }
  const res = await GET(new Request(`https://eth.test/api/v1/contracts/${address}`), { params: Promise.resolve({ address }) })
  expect((await res.json()).contract).toMatchObject({ address, verifySource: 'sourcify', verifyMatch })
})
