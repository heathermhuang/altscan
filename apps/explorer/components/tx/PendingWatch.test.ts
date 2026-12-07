import { describe, expect, it } from 'vitest'
import { mergeTxStatus } from './PendingWatch'

describe('mergeTxStatus', () => {
  it('a pending answer changes nothing', () => {
    const held = { pending: true }
    expect(mergeTxStatus(held, { pending: true })).toBe(held)
  })

  it('every in-a-block answer replaces the value, so the refresh is retried on each poll', () => {
    const first = { pending: false }
    expect(mergeTxStatus({ pending: true }, first)).toBe(first)
    const again = { pending: false }
    expect(mergeTxStatus(first, again)).toBe(again)
    expect(mergeTxStatus(first, { pending: true })).toBe(first) // a node a block behind cannot undo it
  })
})
