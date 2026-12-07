import { describe, expect, it } from 'vitest'
import { toTxRowView } from '@/lib/tx-row-view'
import { chainConfig } from '@/lib/chain'

const base = {
  hash: '0xABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  fromAddress: '0x10ed43c718714eb63d5aa57b78b54704e256024e',
  toAddress: '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed',
  value: '1500000000000000000',
  status: true,
  timestamp: new Date(1_000_000_000),
}

describe('toTxRowView', () => {
  it('formats a row the way TxTable showed it: short hash, labelled or short checksummed addresses, amount and age', () => {
    const v = toTxRowView(base, 1_000_000_000 + 5_000)
    expect(v.hash).toBe(base.hash)
    expect(v.hashText).toBe('0xabcdef…56789')
    expect(v.t).toBe(1_000_000)
    expect(v.ago).toBe('5s ago')
    expect(v.to).toEqual({ href: '/address/0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed', text: '0x5aAeb6…BeAed' })
    expect(v.from.href).toBe('/address/0x10ed43c718714eb63d5aa57b78b54704e256024e')
    if (chainConfig.key === 'bnb') expect(v.from.text).toBe('PancakeSwap: Router v2') // labels are per chain
    expect(v.value).toBe(`1.5 ${chainConfig.currency}`)
    expect(v.status).toBe(true)
  })

  it('keeps an unknown status unknown and a contract creation without a To', () => {
    const v = toTxRowView({ ...base, toAddress: null, status: undefined })
    expect(v.to).toBeNull()
    expect(v.status).toBeNull()
  })
})
