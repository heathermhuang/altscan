import { describe, it, expect } from 'vitest'
import { assertFitsStoredChain, BlockContinuityError, firstBreak } from './block-continuity'

const link = (number: number, hash: string, parentHash: string) => ({ number, hash, parentHash })

describe('firstBreak', () => {
  it('is null for one continuous chain', () => {
    expect(firstBreak([link(9, '0xa', '0x0'), link(10, '0xb', '0xa'), link(11, '0xc', '0xb')])).toBeNull()
  })

  it('names the lowest height whose parent is not the stored block below it', () => {
    // 10 and 11 came from different forks, each checked before the other was stored.
    expect(firstBreak([link(9, '0xa', '0x0'), link(10, '0xb', '0xa'), link(11, '0xd', '0xe'), link(12, '0xf', '0x1')])).toBe(11)
  })

  it('does not count a missing height as a break', () => {
    expect(firstBreak([link(9, '0xa', '0x0'), link(11, '0xc', '0xb')])).toBeNull()
  })

  it('ignores letter case', () => {
    expect(firstBreak([link(9, '0xAB', '0x0'), link(10, '0xc', '0xab')])).toBeNull()
  })
})

describe('assertFitsStoredChain', () => {
  const stored = [link(9, '0xa', '0x0'), link(10, '0xb', '0xa'), link(11, '0xc', '0xb')]

  it('accepts the stored block itself', () => {
    expect(() => assertFitsStoredChain(link(10, '0xB', '0xA'), stored)).not.toThrow()
  })

  it('refuses a different block at a stored height, a wrong parent, and a wrong child', () => {
    expect(() => assertFitsStoredChain(link(10, '0xd', '0xa'), stored)).toThrow(BlockContinuityError)
    expect(() => assertFitsStoredChain(link(12, '0xe', '0xd'), stored)).toThrow(/parent/)
    expect(() => assertFitsStoredChain(link(8, '0xf', '0x0'), stored)).toThrow(/stored block 9/)
  })
})
