/**
 * Compact numbers, signed percentages and the other plain number formats. Their own module with no imports, so a client component can
 * use them without lib/format (which pulls ethers). lib/format re-exports them.
 */

const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
// 999.995T is the first value that would round to "1000T", so it is where the ladder stops.
const COMPACT_CAP = 999_995_000_000_000

/**
 * The one compact number: 8265400000 -> "8.27B", 345600000 -> "345.6M", 12340 -> "12.34K".
 * Up to two decimals, no trailing zeros, and a value that rounds up to the next unit
 * carries into it (999995 -> "1M", never "1000K"). Intl rounds on the decimal reading, so the
 * carry holds at every boundary.
 *
 * T is the last unit. A figure past 999T reads "999T+", the way a capped count elsewhere reads
 * "10,000+": such a supply or market value is a junk or unit-confused token, and "1000000.00T"
 * would only pretend to precision it does not have. A non-zero value that would round to 0.00
 * reads "<0.01" (or ">-0.01" below zero), never "0" or "-0". `prefix` goes in front of the
 * digits, after any sign ("-$5M"). "—" when there is no number.
 */
export function formatCompact(n: number | null | undefined, prefix = ''): string {
  if (n == null || !Number.isFinite(n)) return '—'
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  if (abs >= COMPACT_CAP) return `${sign}${prefix}999T+`
  if (abs > 0 && abs < 0.005) return n > 0 ? `<${prefix}0.01` : `>-${prefix}0.01`
  return `${sign}${prefix}${COMPACT.format(abs)}`
}

/** Compact USD for large figures: $1.25B, $345.6M, $12.34K, $999T+. */
export function formatCompactUsd(n: number | null | undefined): string {
  return formatCompact(n, '$')
}

/** The homepage's native coin price: "$612.50", "$1,234.50", always two decimals. */
export function formatNativePrice(n: number): string {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** Signed percentage to 2dp, e.g. "+3.20%" / "-1.50%". */
export function formatPercent(n: number): string {
  if (!Number.isFinite(n)) return '—'
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`
}

export function formatNumber(n: number | bigint): string {
  if (typeof n === 'bigint') return n.toLocaleString('en-US')
  return Number(n).toLocaleString('en-US')
}

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th … 21st. */
export function ordinal(n: number): string {
  const t = n % 100
  if (t >= 11 && t <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

/** A percentage to one decimal. A non-zero share under 0.1 reads "<0.1", never a false "0.0". */
export function formatShare(pct: number): string {
  return pct > 0 && pct < 0.1 ? '<0.1' : pct.toFixed(1)
}
