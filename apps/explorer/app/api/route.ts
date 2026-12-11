import { checkIpRateLimit } from '@/lib/api-rate-limit'
import { apiJson } from '@/lib/api-serialize'
import { handleEtherscan } from '@/lib/etherscan-api'
import { etherscanDeps } from '@/lib/etherscan-data'

export const dynamic = 'force-dynamic'

/** GET /api?module=…&action=… : the Etherscan-compatible subset (lib/etherscan-api.ts). */
export async function GET(request: Request) {
  // The /api/v1 budget for this client IP. The body is Etherscan's own for a spent limit, which its clients back off on.
  if (!(await checkIpRateLimit(request.headers))) {
    return apiJson({ status: '0', message: 'NOTOK', result: 'Max rate limit reached' }, { status: 429 })
  }
  return handleEtherscan(new URL(request.url).searchParams, etherscanDeps)
}
