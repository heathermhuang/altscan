import { describe, expect, it, vi } from 'vitest'
import { getLiveGas, publishLiveGas, subscribeLiveGas } from '@/lib/live-gas'
import type { GasView } from '@/lib/gas-view'

const view = (n: number | null, gwei = '1'): GasView => ({
  n, strip: null, tiles: [], note: '', card: { label: 'Gas Price', gwei, belowFloor: false },
})

describe('live gas store', () => {
  it('takes a view for the same or a newer block and drops one for an older block (another instance behind)', () => {
    const fn = vi.fn()
    const off = subscribeLiveGas(fn)
    publishLiveGas(view(100, 'a'))
    publishLiveGas(view(99, 'old'))
    publishLiveGas(view(null, 'no strip'))
    expect(getLiveGas()?.card.gwei).toBe('a')
    publishLiveGas(view(100, 'b')) // same block, a newer node reading
    publishLiveGas(view(101, 'c'))
    expect(getLiveGas()?.card.gwei).toBe('c')
    expect(fn).toHaveBeenCalledTimes(3)
    off()
  })
})
