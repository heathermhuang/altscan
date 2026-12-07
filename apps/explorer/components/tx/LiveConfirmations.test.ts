import { describe, expect, it } from 'vitest'
import { confirmationsText, mergeChainTip } from './LiveConfirmations'

describe('confirmationsText', () => {
  it('counts from the tip, grouped', () => {
    expect(confirmationsText(1_000_000, 777)).toBe('999,223 Confirmations')
  })

  it('nothing to show: no tip, the tx is the tip, or a tip behind the tx (a node that lags)', () => {
    expect(confirmationsText(null, 777)).toBeNull()
    expect(confirmationsText(777, 777)).toBeNull()
    expect(confirmationsText(700, 777)).toBeNull()
  })
})

describe('mergeChainTip only moves forward', () => {
  it('a newer tip replaces; an older, equal or missing one is dropped', () => {
    const held = { tip: 100 }
    expect(mergeChainTip(held, { tip: 101 })).toEqual({ tip: 101 })
    expect(mergeChainTip(held, { tip: 99 })).toBe(held)
    expect(mergeChainTip(held, { tip: 100 })).toBe(held)
    expect(mergeChainTip(held, { tip: null })).toBe(held)
  })

  it('a page rendered without a tip takes the first one', () => {
    expect(mergeChainTip({ tip: null }, { tip: 5 })).toEqual({ tip: 5 })
  })
})
