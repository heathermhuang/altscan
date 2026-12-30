import { describe, expect, it } from 'vitest'
import { GAS_PRESETS, feeNative, feeUsd, feeWei, parseGasLimit } from './gas-calculator'

describe('gas fee calculator', () => {
  it('fee = gas limit × gas price, in wei', () => {
    expect(feeWei(21000n, '50000000')).toBe(1_050_000_000_000n)
    expect(feeWei(21000n, null)).toBeNull()
  })

  it('a plain transfer is exactly 21,000 gas and is the first preset', () => {
    expect(GAS_PRESETS[0]).toEqual({ label: 'Transfer', gas: 21000 })
  })

  it('shows a small fee in the native coin without rounding it to zero', () => {
    expect(feeNative(1_050_000_000_000n)).toBe('0.00000105')     // BNB transfer at 0.05 Gwei
    expect(feeNative(252_000_000_000_000n)).toBe('0.000252')      // ETH transfer at 12 Gwei
    expect(feeNative(1_234_567_890_000_000_000n)).toBe('1.234567')
    expect(feeNative(0n)).toBe('0')
  })

  it('prices the fee in USD, to two significant digits below a dollar', () => {
    expect(feeUsd(1_050_000_000_000n, 600)).toBe('$0.00063')
    expect(feeUsd(252_000_000_000_000n, 3000)).toBe('$0.76')
    expect(feeUsd(2_000_000_000_000_000n, 3000)).toBe('$6.00')
    expect(feeUsd(1n, 600)).toBe('<$0.000001')
  })

  it('accepts a whole gas limit up to a block and nothing else', () => {
    expect(parseGasLimit('65000')).toBe(65000n)
    expect(parseGasLimit(' 21000 ')).toBe(21000n)
    for (const bad of ['', '0', '-5', '1.5', 'abc', '1e5', '200000001']) expect(parseGasLimit(bad)).toBeNull()
  })
})
