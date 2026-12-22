/**
 * The guard and audit trail on /api/admin/* (2026-12-20 audit, finding 12): wrong bearers were never throttled, and a
 * prune or index run left no record. The database is faked; nothing here reaches one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'

const SECRET = 's'.repeat(40)
const h = vi.hoisted(() => ({ statements: [] as string[], params: [] as unknown[][], auditFails: false }))
const dialect = new PgDialect()

vi.mock('@/lib/db', async () => {
  const { schema } = await import('@altscan/db')
  const execute = async (q: SQL) => {
    const { sql, params } = dialect.sqlToQuery(q)
    if (h.auditFails && sql.includes('explorer_settings_audit')) throw new Error('audit down')
    h.statements.push(sql.trim())
    h.params.push(params)
    return [{ c: 0 }]
  }
  return { schema, db: { execute, select: () => ({ from: async () => [] }) } }
})

const call = (path: string, bearer: string | null, ip: string, method = 'POST') =>
  new NextRequest(`https://x.test/api/admin/${path}`, {
    method,
    headers: { ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }), 'x-forwarded-for': ip },
  })
const prune = async (r: NextRequest) => (await import('./db-prune/route')).POST(r)
const indexes = async (r: NextRequest) => (await import('./db-indexes/route')).POST(r)

beforeEach(() => {
  h.statements.length = 0; h.params.length = 0; h.auditFails = false
  delete process.env.REDIS_URL
  process.env.ADMIN_SECRET = SECRET
  vi.resetModules()
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {})
})

describe('failed admin attempts', () => {
  it('are throttled per client, and a throttled client is refused even with the right secret', async () => {
    const seen: number[] = []
    for (let i = 0; i < 25; i++) seen.push((await prune(call('db-prune?dry=true', `guess-${i}`, '198.51.100.9'))).status)
    expect(seen.slice(0, 20)).toEqual(Array(20).fill(401))
    expect(seen.slice(20)).toEqual(Array(5).fill(429))
    expect((await prune(call('db-prune?dry=true', SECRET, '198.51.100.9'))).status).toBe(429)
    expect((await prune(call('db-prune?dry=true', SECRET, '198.51.100.10'))).status).toBe(200)
  })

  it('count across every admin route', async () => {
    for (let i = 0; i < 20; i++) await prune(call('db-prune', `guess-${i}`, '198.51.100.11'))
    const { GET } = await import('./settings/route')
    expect((await GET(call('settings', 'another', '198.51.100.11', 'GET'))).status).toBe(429)
  })

  it('do not include successful requests, or ones with no bearer', async () => {
    for (let i = 0; i < 60; i++) expect((await prune(call('db-prune?dry=true', SECRET, '198.51.100.12'))).status).toBe(200)
    for (let i = 0; i < 60; i++) expect((await prune(call('db-prune', null, '198.51.100.12'))).status).toBe(401)
    expect((await prune(call('db-prune?dry=true', SECRET, '198.51.100.12'))).status).toBe(200)
  })
})

describe('the audit row', () => {
  const isAudit = (s: string) => s.startsWith('INSERT INTO explorer_settings_audit')

  it('is written before a prune deletes anything, with its parameters and the caller address', async () => {
    expect((await prune(call('db-prune?days=9&vacuum=full', SECRET, '198.51.100.20'))).status).toBe(200)
    const audit = h.statements.findIndex(isAudit)
    const firstDelete = h.statements.findIndex((s) => s.startsWith('DELETE'))
    expect(audit).toBeGreaterThanOrEqual(0)
    expect(audit).toBeLessThan(firstDelete)
    expect(h.params[audit][0]).toBe('admin:db-prune')
    expect(JSON.parse(h.params[audit][1] as string)).toEqual({ days: 9, vacuum: 'full', ip: '198.51.100.20' })
  })

  it('is written before indexes are created', async () => {
    expect((await indexes(call('db-indexes', SECRET, '198.51.100.21'))).status).toBe(200)
    expect(isAudit(h.statements[0])).toBe(true)
    expect(h.params[0][0]).toBe('admin:db-indexes')
  })

  it('is not written for a dry run', async () => {
    await prune(call('db-prune?dry=true', SECRET, '198.51.100.22'))
    expect(h.statements.some(isAudit)).toBe(false)
  })

  it('failing stops the action', async () => {
    h.auditFails = true
    expect((await prune(call('db-prune', SECRET, '198.51.100.23'))).status).toBe(500)
    expect((await indexes(call('db-indexes', SECRET, '198.51.100.23'))).status).toBe(500)
    expect(h.statements.filter((s) => /^(DELETE|VACUUM|CREATE)/.test(s))).toEqual([])
  })
})
