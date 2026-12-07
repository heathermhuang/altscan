import { describe, expect, it } from 'vitest'
import { timeAgo } from '@/lib/time-ago'
import { timeAgo as fromFormat } from '@/lib/format'

const at = (s: number) => new Date(s * 1000)

describe('timeAgo', () => {
  it('reads seconds, minutes, hours and days against `now`', () => {
    expect(timeAgo(at(100), 105_000)).toBe('5s ago')
    expect(timeAgo(at(100), 100_000 + 125_000)).toBe('2m ago')
    expect(timeAgo(at(0), 7_200_000)).toBe('2h ago')
    expect(timeAgo(at(0), 3 * 86_400_000)).toBe('3d ago')
  })

  it('says "just now" for a time ahead of the clock (a visitor clock running slow)', () => {
    expect(timeAgo(at(200), 100_000)).toBe('just now')
  })

  it('is the same function lib/format exports', () => {
    expect(fromFormat).toBe(timeAgo)
  })
})
