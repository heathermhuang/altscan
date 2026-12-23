import { NextResponse } from 'next/server'
import { db, schema } from '@/lib/db'
import { eq, sql } from 'drizzle-orm'
import { sealSigningKey } from '@altscan/db'
import { authFailure, authRequest, requireApiKeyOwner } from '@/lib/api-auth'
import { insertWebhookSql, webhookSealKey } from '@/lib/webhook-insert'
import { resolveEventTypes } from '@/lib/webhook-event-types'
import crypto from 'crypto'
import { chainConfig } from '@/lib/chain'
import { isHexAddress, isLowerHexAddress } from '@/lib/hex'
import { positiveIntEnv } from '@/lib/env'
import { readJsonObject } from '@/lib/json-body'

export const dynamic = 'force-dynamic'

/**
 * Caps across owners. The per-owner caps below bound one wallet, and a wallet is free: on 2026-10-22 69 fresh wallets
 * each minted a key and registered one webhook, within one hour, on both chains, every one aimed at the same host.
 * So the active webhooks are capped in total, and per URL hostname. Registrations already past either cap stay
 * active; only new ones are refused.
 */
const WEBHOOK_GLOBAL_MAX = positiveIntEnv('WEBHOOK_GLOBAL_MAX', 100)
const WEBHOOK_MAX_PER_HOST = positiveIntEnv('WEBHOOK_MAX_PER_HOST', 5)
const WEBHOOK_URL_MAX = 2048

/** The hostname the per-host cap counts by. A trailing dot (`example.org.`) is the same host, written fully qualified. */
function hostKey(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, '')
}

/** hostKey of a stored URL, or null when it does not parse. */
function hostOf(url: string): string | null {
  try { return hostKey(new URL(url)) } catch { return null }
}

// GET: list webhooks for an owner — requires X-API-Key matching ownerAddress
export async function GET(request: Request) {
  const auth = await authRequest(request)
  if (!auth.ok) return authFailure(auth)

  const { searchParams } = new URL(request.url)
  const owner = searchParams.get('owner')?.toLowerCase()
  if (!owner || !isLowerHexAddress(owner)) {
    return NextResponse.json({ error: 'Missing or invalid owner address' }, { status: 400 })
  }

  const ownerAuth = await requireApiKeyOwner(request, owner)
  if (!ownerAuth.ok) return NextResponse.json({ error: ownerAuth.error }, { status: ownerAuth.status })

  const webhooks = await db.select({
    id: schema.webhooks.id,
    url: schema.webhooks.url,
    watchAddress: schema.webhooks.watchAddress,
    eventTypes: schema.webhooks.eventTypes,
    active: schema.webhooks.active,
    createdAt: schema.webhooks.createdAt,
    lastTriggeredAt: schema.webhooks.lastTriggeredAt,
    failCount: schema.webhooks.failCount,
  }).from(schema.webhooks).where(eq(schema.webhooks.ownerAddress, owner))

  return NextResponse.json({ webhooks })
}

// POST: register a new webhook (requires API key ownership)
export async function POST(request: Request) {
  const auth = await authRequest(request)
  if (!auth.ok) return authFailure(auth)

  const body = await readJsonObject(request)
  if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  const { ownerAddress, url, watchAddress, eventTypes } = body

  if (typeof ownerAddress !== 'string' || !isHexAddress(ownerAddress)) {
    return NextResponse.json({ error: 'Invalid ownerAddress' }, { status: 400 })
  }

  // Verify the requesting API key belongs to the ownerAddress
  const ownerAuth = await requireApiKeyOwner(request, ownerAddress.toLowerCase())
  if (!ownerAuth.ok) return NextResponse.json({ error: ownerAuth.error }, { status: ownerAuth.status })

  // Parse and validate URL — block localhost + private IPs (SSRF protection)
  if (!url) {
    return NextResponse.json({ error: 'url is required' }, { status: 400 })
  }
  if (typeof url !== 'string' || url.length > WEBHOOK_URL_MAX) {
    return NextResponse.json({ error: `url must be a string of at most ${WEBHOOK_URL_MAX} characters` }, { status: 400 })
  }
  // The URL parser accepts a NUL by encoding it, but the raw string is what gets stored, and Postgres text refuses one.
  if (url.includes('\0')) {
    return NextResponse.json({ error: 'Invalid URL format' }, { status: 400 })
  }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    return NextResponse.json({ error: 'Invalid URL format' }, { status: 400 })
  }
  // Require HTTPS — webhook payloads contain HMAC signatures; HTTP allows MITM
  if (parsedUrl.protocol !== 'https:') {
    return NextResponse.json({ error: 'Webhook URL must use HTTPS' }, { status: 400 })
  }
  // Delivery dials 443 only, so refuse any other port here rather than store a webhook that can never fire. The URL
  // parser drops an explicit :443, so an empty port is 443.
  if (parsedUrl.port !== '') {
    return NextResponse.json({ error: 'Webhook URL must use the default HTTPS port (443)' }, { status: 400 })
  }
  const hostname = hostKey(parsedUrl)
  // Block internal/private networks — prevents SSRF against internal services
  const blockedHosts = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|0\.0\.0\.0|169\.254\.|::1|fc00:|fe80:|0x|%)/
  if (blockedHosts.test(hostname)) {
    return NextResponse.json({ error: 'Webhook URL must be a public endpoint' }, { status: 400 })
  }
  // Block numeric IPs entirely — DNS rebinding defense (attacker points domain to internal IP after validation)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) || hostname.includes(':')) {
    return NextResponse.json({ error: 'Webhook URL must use a domain name, not an IP address' }, { status: 400 })
  }

  if (watchAddress !== undefined && watchAddress !== null
      && (typeof watchAddress !== 'string' || (watchAddress !== '' && !isHexAddress(watchAddress)))) {
    return NextResponse.json({ error: 'Invalid watchAddress' }, { status: 400 })
  }

  // Only 'tx' is delivered: refuse a list without it, and store just 'tx' from a mixed one.
  const resolved = resolveEventTypes(eventTypes)
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: 400 })
  }
  const sanitizedEvents = resolved.eventTypes

  // Generate a raw secret and store its SHA-256. The raw secret is returned once
  // and never stored, but it is NOT the signing key: delivery uses the SHA-256 as
  // the HMAC key (webhook-notifier.ts), so a read of it can forge signatures for
  // this webhook. With WEBHOOK_SECRET_KEY set here (the same value as this chain's
  // indexer), it is sealed before it is written, so no plaintext key ever reaches
  // the table or its write-ahead log. Without it, the plaintext is stored and the
  // indexer seals it within a minute (packages/db/webhook-secret.ts).
  const sealKey = webhookSealKey()
  if (sealKey === 'malformed') {
    console.error('[webhooks] WEBHOOK_SECRET_KEY is set but malformed; refusing registrations rather than storing plaintext keys')
    return NextResponse.json({ error: 'Webhook registration is temporarily unavailable' }, { status: 503 })
  }
  const rawSecret = crypto.randomBytes(32).toString('hex')
  const secretHash = crypto.createHash('sha256').update(rawSecret).digest('hex')

  const owner = ownerAddress.toLowerCase()

  // Cap webhooks per owner. Each active webhook fires every block, so an
  // uncapped owner could register many webhooks pointing at a victim URL and
  // turn the indexer into an amplifier. Global (address-less) webhooks match
  // EVERY tx, so they are capped tighter than address-scoped ones.
  //
  // Count + insert run in one transaction holding a per-owner advisory lock:
  // without it, N parallel POSTs all read the same pre-insert count and sail
  // past the cap (the amplification path the cap exists to close). The xact
  // lock releases automatically on commit/rollback.
  let created: { id: number } | undefined
  let capError: string | null = null
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${owner}))`)
    // Then the one lock every registration takes, always in this order (owner, then global), so the total and per-host
    // counts are read and acted on by one registration at a time and cannot deadlock.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('webhooks:global'))`)

    const existing = await tx.select({ watchAddress: schema.webhooks.watchAddress })
      .from(schema.webhooks)
      .where(eq(schema.webhooks.ownerAddress, owner))
    if (existing.length >= 10) {
      capError = 'Maximum 10 webhooks per address'
      return
    }
    if (!watchAddress) {
      const globalCount = existing.filter((w) => w.watchAddress === null).length
      if (globalCount >= 2) {
        capError = 'Maximum 2 global (address-less) webhooks per address'
        return
      }
    }

    // Read with the same URL parser as the request's, so the comparison cannot drift from a SQL pattern.
    const active = await tx.select({ url: schema.webhooks.url })
      .from(schema.webhooks)
      .where(eq(schema.webhooks.active, true))
    if (active.length >= WEBHOOK_GLOBAL_MAX) {
      capError = 'Webhook registrations are full on this explorer; try again later'
      return
    }
    if (active.filter((w) => hostOf(w.url) === hostname).length >= WEBHOOK_MAX_PER_HOST) {
      capError = `Maximum ${WEBHOOK_MAX_PER_HOST} active webhooks per URL host`
      return
    }

    // Not tx.insert(schema.webhooks): see insertWebhookSql.
    const fields = {
      ownerAddress: owner,
      url,
      watchAddress: watchAddress?.toLowerCase() ?? null,
      eventTypes: sanitizedEvents,
    }
    let row: Parameters<typeof insertWebhookSql>[0] = { ...fields, secret: secretHash }
    if (sealKey) {
      // The seal is bound to the row's id, so reserve it first.
      const [reserved] = Array.from(await tx.execute(
        sql`SELECT nextval(pg_get_serial_sequence('webhooks', 'id'))::int AS id`,
      ) as Iterable<{ id: number }>)
      row = { ...fields, id: reserved.id, secretEnc: sealSigningKey(secretHash, sealKey, reserved.id) }
    }
    const rows = await tx.execute(insertWebhookSql(row))
    created = Array.from(rows as Iterable<{ id: number }>)[0]
  })
  if (capError || !created) {
    return NextResponse.json({ error: capError ?? 'Webhook creation failed' }, { status: 400 })
  }

  return NextResponse.json({
    id: created.id,
    secret: rawSecret,
    eventTypes: sanitizedEvents,
    ignoredEventTypes: resolved.ignoredEventTypes,
    message: `Webhook created. Keep the secret — it will not be shown again. ${chainConfig.brandName} sends ONE POST per block with an X-BNBScan-Signature header (HMAC-SHA256 of the raw JSON body using sha256(yourSecret) as the HMAC key). The body batches matching transactions: { event, timestamp, blockNumber, blockHash, chainId, count, data: [ { hash, blockNumber, from, to, value }, ... ] }.`,
  }, { status: 201 })
}
