import { describe, expect, it } from 'vitest'
import { blocksWord } from './LiveBlockTape'

describe('the "since you arrived" count', () => {
  it('says "block" for exactly one', () => {
    expect(blocksWord(1)).toBe('block')
  })

  it('says "blocks" for any other count', () => {
    expect(blocksWord(2)).toBe('blocks')
    expect(blocksWord(59)).toBe('blocks')
    expect(blocksWord(0)).toBe('blocks')
  })
})
