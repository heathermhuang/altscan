/**
 * "5s ago", "2m ago", "3h ago", "4d ago". Its own module with no imports, so a client component can
 * use it without lib/format (which pulls ethers). lib/format re-exports it.
 */
export function timeAgo(date: Date, now: number = Date.now()): string {
  const seconds = Math.floor((now - date.getTime()) / 1000)
  if (seconds < 0) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}
