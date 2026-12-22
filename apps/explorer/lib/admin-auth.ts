import { createHash, timingSafeEqual } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { checkRateLimit, clientIpBucket, clientIpFromHeaders, rateLimitResponse, refundRateLimit } from './api-rate-limit'
import { db } from './db'

/** As ALTSCAN_SERVICE_TOKEN (api-rate-limit.ts): anything shorter is guessable, so it is treated as unset. */
const MIN_SECRET_LENGTH = 32
const MAX_FAILURES_PER_MINUTE = 20

const configured = process.env.ADMIN_SECRET || ''
const ADMIN_SECRET = configured.length >= MIN_SECRET_LENGTH ? configured : ''
if (configured && !ADMIN_SECRET) {
  console.error(`[admin-auth] ADMIN_SECRET is shorter than ${MIN_SECRET_LENGTH} characters; refusing every admin request. Set a longer one (openssl rand -hex 32).`)
}

const digest = (s: string) => createHash('sha256').update(s).digest()

/** Constant-time Bearer ADMIN_SECRET check. Admin routes use refuseNonAdmin, which also throttles failures. */
export function isAdminRequest(request: Request): boolean {
  if (!ADMIN_SECRET) return false
  return timingSafeEqual(digest(request.headers.get('authorization') ?? ''), digest(`Bearer ${ADMIN_SECRET}`))
}

/**
 * The guard for /api/admin/*: null to go ahead, otherwise the 401 or 429 to return.
 *
 * Failed attempts are limited per client. A client over the limit is refused even with the right secret: otherwise the
 * limit would not slow guessing, since the one right guess would still get through. Each attempt is charged up front and
 * refunded when it succeeds, so working clients are never limited.
 */
export async function refuseNonAdmin(request: Request): Promise<NextResponse | null> {
  const unauthorized = () => NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  if (!request.headers.get('authorization')) return unauthorized()
  const bucket = `admin-fail:${clientIpBucket(request.headers)}`
  if (!(await checkRateLimit(bucket, MAX_FAILURES_PER_MINUTE))) return rateLimitResponse()
  if (!isAdminRequest(request)) return unauthorized()
  await refundRateLimit(bucket)
  return null
}

/**
 * Record an admin action before it runs; a failure throws, so the action does not run unrecorded. It shares
 * explorer_settings_audit under an `admin:` key, which is never a settings key, so settings history does not show it.
 */
export async function auditAdminAction(request: Request, action: string, detail: Record<string, unknown> = {}): Promise<void> {
  const value = JSON.stringify({ ...detail, ip: clientIpFromHeaders(request.headers) })
  await db.execute(sql`
    INSERT INTO explorer_settings_audit (key, value, version)
    VALUES (${`admin:${action}`}, ${value}::jsonb, 0)
  `)
}
