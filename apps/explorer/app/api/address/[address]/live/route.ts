import { NextResponse } from 'next/server'
import { checkRateLimit, clientIpBucket, rateLimitResponse } from '@/lib/api-rate-limit'
import { liveAddressNow } from '@/lib/address-live'
import { isHexAddress } from '@/lib/hex'

// An API route may be dynamic; a page may not (AGENTS.md: ISR only).
export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * GET /api/address/<addr>/live: the address's native balance and its newest page of indexed transactions,
 * formatted (lib/address-live.ts), for its page's live parts (app/address/[address]/LiveAddress.tsx). A part
 * that could not be read is null. Not part of the public API: its shape follows the page.
 */
export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }) {
  const addr = (await params).address.toLowerCase()
  if (!isHexAddress(addr)) return NextResponse.json({ error: 'Invalid address' }, { status: 400, headers: NO_STORE })
  // Its own bucket: an open address page must not use up the /api/v1 budget (rl:<ip>).
  if (!(await checkRateLimit(`addrlive:${clientIpBucket(request.headers)}`))) return rateLimitResponse(NO_STORE)
  return NextResponse.json(await liveAddressNow(addr), { headers: { 'cache-control': 'public, max-age=4' } })
}
