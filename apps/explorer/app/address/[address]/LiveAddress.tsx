'use client'

import { createContext, useContext, type ReactNode } from 'react'
import { chainConfig } from '@/lib/chain-client'
import { useLivePoll } from '@/lib/live-hooks'
import { toLedgerRows } from '@/lib/ledger'
import { AddressLedger } from '@/components/tape/AddressLedger'
import { ListAddressLink, type ListAddress } from '@/components/ui/ListAddressLink'
import { TxnsTable } from './TxnsTable'

/** The native balance as the address page prints it, formatted on the server (lib/address-live.ts). */
export interface AddressBalanceView {
  /** Two decimals, for the lead sentence. */
  holds: string
  /** Eight decimals, for the balance fact. */
  full: string
  /** "$1,234.56", or null when there is no price or the balance is zero. */
  usd: string | null
  /** "$1.2K", or null under ten cents. */
  usdCompact: string | null
}

/** One of the address's transactions, as the Transactions tab draws it. */
export interface AddressTxView {
  hash: string
  /** The transaction's time, ms. */
  t: number
  /** Wei, as the column stores it. */
  value: string
  from: string
  to: string | null
  block: number
  index: number
  /** Sent by this address. */
  out: boolean
  /** The other side: the recipient of an outgoing tx (null for a contract creation), else the sender. */
  other: ListAddress | null
  /** It reverted, so it moved no value: marked in the table, and drawn as no native movement in the ledger. */
  failed: boolean
}

/**
 * What /api/address/<addr>/live returns: `at` is when its reads started (ms). A part that could not be
 * read is null, and the page keeps the one it has.
 */
export interface LiveAddress {
  at: number
  balance: AddressBalanceView | null
  txs: AddressTxView[] | null
}

/** An address page polls less often than the list pages: each poll reads the node as well as the database. */
export const ADDRESS_POLL_MS = 8000

/** A later read wins part by part; an answer that started earlier (from a web instance's older read) is dropped. */
export const mergeLiveAddress = (held: LiveAddress, next: LiveAddress): LiveAddress =>
  next.at > held.at ? { at: next.at, balance: next.balance ?? held.balance, txs: next.txs ?? held.txs } : held

const Live = createContext<LiveAddress | null>(null)

/** Polls the address's balance and newest transactions for the parts of the page below it. */
export function LiveAddressProvider({ addr, initial, children }: { addr: string; initial: LiveAddress; children: ReactNode }) {
  const live = useLivePoll(`/api/address/${addr}/live`, ADDRESS_POLL_MS, initial, mergeLiveAddress)
  return <Live.Provider value={live}>{children}</Live.Provider>
}

/**
 * One piece of the balance: `holds` and `full` with the currency, `usdCompact` as " ($1.2K)" (nothing
 * under ten cents). `full` reads "Unavailable" when the balance was never read. `usd` is a whole `<dd>`
 * (`className`), drawn only while there is a USD figure: the first render may have none and a later poll one.
 */
export function LiveBalance({ part, className }: { part: 'holds' | 'full' | 'usd' | 'usdCompact'; className?: string }) {
  const b = useContext(Live)?.balance ?? null
  if (part === 'full') return <>{b ? `${b.full} ${chainConfig.currency}` : 'Unavailable'}</>
  if (!b) return null
  if (part === 'holds') return <>{b.holds} {chainConfig.currency}</>
  if (part === 'usdCompact') return <>{b.usdCompact ? ` (${b.usdCompact})` : ''}</>
  return b.usd ? <dd className={className}>{b.usd}</dd> : null
}

/** The newest indexed transactions as last polled: null before the first answer, or outside a provider. */
export function useLiveTxs(): AddressTxView[] | null {
  return useContext(Live)?.txs ?? null
}

/** How many transactions each poll returns (lib/address-live.ts reads the page's PER_PAGE; a test pins the two equal). */
export const LIVE_TXS_ROWS = 25

/**
 * The indexed transactions shown above a provider's history page (TxnsLazy.tsx), newest first. `detached`: a poll
 * no longer reached back to the rows shown, so transactions may be missing between them; the view then shows only
 * the newest polled page, as the local-index view does, and never a gap.
 */
export interface LiveHead { rows: AddressTxView[]; detached: boolean }

export const EMPTY_HEAD: LiveHead = { rows: [], detached: false }

/**
 * `held` extended by a poll (`indexed`): its rows in a later block than everything shown (the history page and
 * `held`) and not already shown. Rows a poll window has rolled past stay. The view detaches when the poll does not
 * reach back to the newest row shown (more than a window arrived between polls) or `held` would pass `cap`.
 */
export function extendLive(
  history: readonly { hash: string; blockNumber: string | number }[],
  held: LiveHead,
  indexed: readonly AddressTxView[] | null,
  cap = 500,
): LiveHead {
  if (!indexed || indexed.length === 0 || history.length === 0) return held
  if (held.detached) return { rows: [...indexed], detached: true }
  // A malformed block makes `top` NaN, and nothing compares greater: no rows rather than wrong ones.
  const top = Math.max(held.rows[0]?.block ?? 0, history.reduce((m, r) => Math.max(m, Number(r.blockNumber)), 0))
  const seen = new Set([...history.map(r => r.hash.toLowerCase()), ...held.rows.map(t => t.hash.toLowerCase())])
  const fresh = indexed.filter(t => t.block > top && !seen.has(t.hash.toLowerCase()))
  if (fresh.length === 0) return held
  // A short window is every indexed row of the address, so it reaches back whatever its blocks.
  const reaches = indexed.length < LIVE_TXS_ROWS || indexed[indexed.length - 1].block <= top
  if (!reaches || held.rows.length + fresh.length > cap) return { rows: [...indexed], detached: true }
  return { rows: [...fresh, ...held.rows], detached: false }
}

/** An indexed transaction in the provider view's Summary column: which way it went, the other side linked. */
export function IndexedSummary({ tx }: { tx: AddressTxView }) {
  if (!tx.other) return <>Contract creation</>
  return <>{tx.out ? 'Sent to ' : 'Received from '}<ListAddressLink a={tx.other} /></>
}

/**
 * The Transactions tab from the local index: the ledger and the table, newest first. `live` (page 1) follows the
 * provider's newest rows; otherwise the page's `initial` rows hold still.
 */
export function LiveAddressTxns({ addr, caption, initial, live }: { addr: string; caption: string; initial: AddressTxView[]; live: boolean }) {
  const polled = useContext(Live)?.txs
  const rows = live && polled ? polled : initial
  return (
    <>
      <AddressLedger
        rows={toLedgerRows(addr, rows.map(r => ({ time: new Date(r.t), fromAddress: r.from, toAddress: r.to, value: r.failed ? '0' : r.value, block: r.block, index: r.index })))}
        currency={chainConfig.currency}
      />
      <div className="bg-card rounded-xl border border-hair overflow-hidden mb-4">
        <div className="overflow-x-auto">
          <TxnsTable
            caption={caption}
            currency={chainConfig.currency}
            detailHeading="From / To"
            rows={rows.map(r => ({
              hash: r.hash,
              timestamp: r.t,
              value: r.value,
              detail: (
                <>
                  {r.failed && <span className="text-warn text-xs">FAILED{' '}</span>}
                  <span className="text-mut text-xs">{r.out ? 'OUT' : 'IN'}{' '}</span>
                  {r.other ? <ListAddressLink a={r.other} /> : <span className="text-mut">Contract Creation</span>}
                </>
              ),
            }))}
          />
        </div>
      </div>
    </>
  )
}
