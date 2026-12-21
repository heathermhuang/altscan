import { NextResponse } from 'next/server'
import crypto from 'crypto'
import { and, eq } from 'drizzle-orm'
import { sealSigningKey } from '@altscan/db'
import { db, schema } from '@/lib/db'
import { authFailure, authRequest, requireApiKeyOwner } from '@/lib/api-auth'
import { isHexAddress } from '@/lib/hex'
import { webhookSealKey } from '@/lib/webhook-insert'

export const dynamic = 'force-dynamic'

/**
 * Give a webhook a new secret. The old one stops verifying at the next delivery: the indexer reads the key again as it
 * claims each delivery, so a run already under way picks up the new one too.
 *
 * Sealing a signing key at rest does not revoke copies taken before it was sealed, from the table or a backup of it
 * (2026-12-20 audit, finding 8). Rotating does. Authorized like DELETE: the caller's API key must belong to ownerAddress,
 * and only that owner's webhook is changed.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authRequest(request)
  if (!auth.ok) return authFailure(auth)

  const { id } = await params
  const webhookId = parseInt(id, 10)
  if (isNaN(webhookId)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 })

  const { searchParams } = new URL(request.url)
  const ownerAddress = searchParams.get('ownerAddress')?.toLowerCase()
  if (!ownerAddress || !isHexAddress(ownerAddress)) {
    return NextResponse.json({ error: 'ownerAddress query param required' }, { status: 400 })
  }

  const ownerAuth = await requireApiKeyOwner(request, ownerAddress)
  if (!ownerAuth.ok) return NextResponse.json({ error: ownerAuth.error }, { status: ownerAuth.status })

  const sealKey = webhookSealKey()
  if (sealKey === 'malformed') {
    console.error('[webhooks] WEBHOOK_SECRET_KEY is set but malformed; refusing rotation rather than storing a plaintext key')
    return NextResponse.json({ error: 'Webhook rotation is temporarily unavailable' }, { status: 503 })
  }

  const rawSecret = crypto.randomBytes(32).toString('hex')
  const signingKey = crypto.createHash('sha256').update(rawSecret).digest('hex')
  // Both columns are set either way, so the old key cannot survive in the other one. Without WEBHOOK_SECRET_KEY the new
  // key is stored in plaintext, as registration does, and the indexer seals it within a minute.
  const updated = await db.update(schema.webhooks)
    .set(sealKey
      ? { secret: null, secretEnc: sealSigningKey(signingKey, sealKey, webhookId) }
      : { secret: signingKey, secretEnc: null })
    .where(and(eq(schema.webhooks.id, webhookId), eq(schema.webhooks.ownerAddress, ownerAddress)))
    .returning({ id: schema.webhooks.id })

  if (updated.length === 0) return NextResponse.json({ error: 'Not found or not authorized' }, { status: 404 })
  return NextResponse.json({
    id: updated[0].id,
    secret: rawSecret,
    message: 'Secret rotated. Keep it: it will not be shown again. Deliveries are signed with the new secret from now on.',
  })
}
