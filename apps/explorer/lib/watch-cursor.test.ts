import { describe, expect, it } from 'vitest'
import { END_OF_BLOCK, NO_ITEM, PAST_EVERY_ITEM, decodeWatchCursor, encodeWatchCursor, type WatchCursor } from './watch-cursor'

const H = '0x' + 'ab'.repeat(32)
const W = '0x' + 'cd'.repeat(20)
const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')

describe('watch cursor', () => {
  it('accepts the largest int4 index', () => {
    expect(decodeWatchCursor(enc([1, H, 0, 2147483647, W, '-1']))?.i).toBe(2147483647)
  })

  // One TransferBatch log yields one row per token id, so a position inside a log needs the token id too.
  it('round-trips a position inside a multi-item log, up to the largest uint256 id', () => {
    const id = (2n ** 256n - 1n).toString()
    const at: WatchCursor = { b: 1, h: H, k: 1, i: 4, w: W, t: id }
    expect(decodeWatchCursor(encodeWatchCursor(at))).toEqual(at)
  })

  // Cursors issued before the token id joined the key had one row per log: they meant "past every row of it".
  it('reads a cursor issued before the token id joined the key as past every item of its log', () => {
    expect(decodeWatchCursor(enc([1, H, 1, 4, W]))).toEqual({ b: 1, h: H, k: 1, i: 4, w: W, t: PAST_EVERY_ITEM })
    expect(BigInt(PAST_EVERY_ITEM)).toBe(2n ** 256n)
  })

  it('round-trips an event position and an end-of-block position', () => {
    const at: WatchCursor = { b: 12345678, h: H, k: 1, i: 4, w: W, t: NO_ITEM }
    const end: WatchCursor = { b: 12345678, h: H, k: END_OF_BLOCK, i: 0, w: '', t: NO_ITEM }
    expect(decodeWatchCursor(encodeWatchCursor(at))).toEqual(at)
    expect(decodeWatchCursor(encodeWatchCursor(end))).toEqual(end)
  })

  it.each([
    ['not base64 JSON', '!!!'],
    ['wrong arity', enc([1, H, 0, 0])],
    ['too many fields', enc([1, H, 0, 0, W, '-1', 0])],
    ['negative block', enc([-1, H, 0, 0, W, '-1'])],
    ['fractional block', enc([1.5, H, 0, 0, W, '-1'])],
    ['bad hash', enc([1, '0x12', 0, 0, W, '-1'])],
    ['unknown kind', enc([1, H, 3, 0, W, '-1'])],
    ['negative index', enc([1, H, 0, -1, W, '-1'])],
    ['index past int4', enc([1, H, 0, 2147483648, W, '-1'])],
    ['bad watched address', enc([1, H, 0, 0, '0xzz', '-1'])],
    ['token id as a number', enc([1, H, 1, 0, W, 5])],
    ['token id not an integer', enc([1, H, 1, 0, W, '1.5'])],
    ['token id below -1', enc([1, H, 1, 0, W, '-2'])],
    ['token id with a leading zero', enc([1, H, 1, 0, W, '05'])],
    ['token id past numeric(78,0)', enc([1, H, 1, 0, W, '1' + '0'.repeat(78)])],
    ['oversized', 'a'.repeat(513)],
  ])('refuses %s', (_, s) => {
    expect(decodeWatchCursor(s)).toBeNull()
  })
})
