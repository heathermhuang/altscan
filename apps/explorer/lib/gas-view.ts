import { formatGwei } from '@/lib/format'
import { chainConfig } from '@/lib/chain'
import { getWebProvider } from '@/lib/rpc'
import { swallow } from '@/lib/observability'
import { feeCard, gasTiersNote, gasTiles, type GasTile, type GasTiers } from '@/lib/gas-tiers'
import { gasBasis, gasLegend, gasStats, gasStripTiles, gasSummary, type GasTapeRow } from '@/lib/gas-tape'
import type { StripTile } from '@/lib/tape'

/**
 * Everything /gas shows that moves, as display strings: built here on the server, both for the
 * page's first render (app/gas/page.tsx) and for each live update (app/api/gas/route.ts), so the
 * two can never format a value differently, and the client needs neither ethers nor the chain config.
 */
export interface GasView {
  /** The newest block in the strip: an update for an older block is dropped (lib/live-gas.ts). */
  n: number | null
  strip: { title: string; tiles: StripTile[]; stats: { main: string; side: string }; label: string; legend: string; summary: string } | null
  tiles: GasTile[]
  note: string
  card: { label: 'Base Fee' | 'Gas Price'; gwei: string; belowFloor: boolean }
}

/** The node's reading for the headline card. Zeros when the RPC is down: the page still renders. */
export async function readFeeRpc(): Promise<{ gasPrice: bigint; baseFeePerGas: bigint | null }> {
  try {
    const provider = await getWebProvider()
    const [feeData, block] = await Promise.all([provider.getFeeData(), provider.getBlock('latest')])
    return { gasPrice: feeData.gasPrice ?? 0n, baseFeePerGas: block?.baseFeePerGas ?? null }
  } catch (e) {
    swallow('gas/query', e)
    return { gasPrice: 0n, baseFeePerGas: null }
  }
}

export function buildGasView(
  tapeRows: GasTapeRow[] | null,
  tiers: GasTiers | null,
  tiersFailed: boolean,
  fee: { gasPrice: bigint; baseFeePerGas: bigint | null },
): GasView {
  const minGasPrice = BigInt(chainConfig.minGasPriceWei)
  const card = feeCard(fee.baseFeePerGas, fee.gasPrice)
  const basis = tapeRows && tapeRows.length > 0 ? gasBasis(tapeRows) : null
  return {
    n: tapeRows && tapeRows.length > 0 ? Math.max(...tapeRows.map(r => r.n)) : null,
    strip: tapeRows && basis ? {
      title: chainConfig.name,
      tiles: gasStripTiles(tapeRows, basis),
      stats: gasStats(tapeRows, basis),
      label: `${chainConfig.name} latest ${tapeRows.length} blocks, width is transactions, fill is ${basis === 'base-fee' ? 'base fee' : 'gas used'}`,
      legend: gasLegend(basis),
      summary: gasSummary(tapeRows, basis),
    } : null,
    tiles: gasTiles(tiers),
    note: gasTiersNote(tiers, chainConfig.features.hasEip1559, tiersFailed),
    card: {
      label: card.label,
      gwei: formatGwei(card.value),
      belowFloor: minGasPrice > 0n && fee.gasPrice < minGasPrice && fee.gasPrice > 0n,
    },
  }
}
