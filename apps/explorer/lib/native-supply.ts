import { chainConfig } from '@/lib/chain'
import { swallow } from '@/lib/observability'

const RETRY_MS = 10 * 60_000

// The native coin's circulating supply, for the homepage cap (Binance price × supply).
// Seeded from chain-config; refined from CoinGecko, the only keyless source left
// (CryptoCompare now answers 401 without a key, CoinCap v2 is gone and v3 needs a key).
// Supply moves only with burns and issuance, so a stale estimate is harmless.
let refined: number | null = null
let lastAttempt = -Infinity

/**
 * Supply = CoinGecko's market cap ÷ its own price, from one response, so a cached
 * answer stays self-consistent. CoinGecko rate-limits Render's shared egress, so
 * this asks at most every 10 minutes and keeps the last good value in between.
 */
export async function getCirculatingSupply(now = Date.now()): Promise<number> {
  if (now - lastAttempt >= RETRY_MS) {
    lastAttempt = now
    const implied = await fetchCoinGeckoSupply()
    // Reject outliers so one bad or wrong-unit answer can't poison the estimate:
    // a real supply drifts slowly, so it stays well within [0.5×, 2×] of the seed.
    const seed = chainConfig.nativeCirculatingSupply
    if (implied !== null && implied >= seed * 0.5 && implied <= seed * 2) refined = implied
  }
  return refined ?? chainConfig.nativeCirculatingSupply
}

async function fetchCoinGeckoSupply(): Promise<number | null> {
  const id = chainConfig.coingeckoId
  try {
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd&include_market_cap=true`,
      { next: { revalidate: 3600 }, signal: AbortSignal.timeout(5000) },
    )
    if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`)
    const coin = (await res.json())?.[id]
    const implied = coin?.usd_market_cap / coin?.usd
    return Number.isFinite(implied) && implied > 0 ? implied : null
  } catch (e) {
    swallow('home/supply-refresh-failed', e)
    return null
  }
}
