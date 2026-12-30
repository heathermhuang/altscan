/**
 * The /gas fee calculator's arithmetic (components/gas/GasCalculator.tsx): fee = gas limit × gas price.
 * No ethers and no chain config, so the client bundle stays light.
 */

/** A transfer of the native coin is exactly 21,000 gas. The others depend on the contract: these are typical amounts. */
export const GAS_PRESETS = [
  { label: 'Transfer', gas: 21000 },
  { label: 'Token transfer', gas: 65000 },
  { label: 'Token swap', gas: 150000 },
] as const

/** More gas than any block on either chain holds: a larger limit is a typing mistake. */
const MAX_GAS_LIMIT = 200_000_000n

/** A whole number of gas from 1 to MAX_GAS_LIMIT, or null. */
export function parseGasLimit(text: string): bigint | null {
  const t = text.trim()
  if (!/^\d{1,9}$/.test(t)) return null
  const n = BigInt(t)
  return n > 0n && n <= MAX_GAS_LIMIT ? n : null
}

/** The fee in wei; null when there is no price to multiply by. */
export function feeWei(gasLimit: bigint, priceWei: string | null): bigint | null {
  return priceWei === null ? null : gasLimit * BigInt(priceWei)
}

/** Wei as the native coin: six decimals from 1 up, four significant digits below it (truncated, never rounded up). */
export function feeNative(wei: bigint): string {
  const s = wei.toString().padStart(19, '0')
  const whole = s.slice(0, -18)
  const frac = s.slice(-18)
  const keep = whole === '0' ? Math.max(frac.search(/[1-9]/), 0) + 4 : 6
  const shown = frac.slice(0, keep).replace(/0+$/, '')
  return shown ? `${whole}.${shown}` : whole
}

/** The fee in USD at `usdPerCoin`. */
export function feeUsd(wei: bigint, usdPerCoin: number): string {
  const usd = (Number(wei) / 1e18) * usdPerCoin
  if (usd < 0.000001) return '<$0.000001'
  return usd < 1 ? `$${usd.toPrecision(2)}` : `$${usd.toFixed(2)}`
}
