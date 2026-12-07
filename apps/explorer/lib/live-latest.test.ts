import { describe, expect, it, vi } from 'vitest'
import { getLiveLatest, publishLiveLatest, subscribeLiveLatest } from '@/lib/live-latest'

describe('live latest block store', () => {
  it('notifies subscribers when a newer block is published, and only then', () => {
    const fn = vi.fn()
    const off = subscribeLiveLatest(fn)
    publishLiveLatest([10, 1000, 5, 50])
    expect(getLiveLatest()).toEqual([10, 1000, 5, 50])
    publishLiveLatest([10, 1000, 5, 50])
    publishLiveLatest([9, 999, 1, 1])
    expect(fn).toHaveBeenCalledTimes(1)
    expect(getLiveLatest()?.[0]).toBe(10)
    off()
    publishLiveLatest([11, 1001, 1, 1])
    expect(fn).toHaveBeenCalledTimes(1)
    expect(getLiveLatest()?.[0]).toBe(11)
  })
})
