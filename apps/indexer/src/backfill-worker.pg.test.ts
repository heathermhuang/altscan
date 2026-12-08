import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createMaintenanceConnection, getDb } from '@altscan/db'

/**
 * Behavioral proof for the backfill worker against a REAL Postgres — the
 * string pins in backfill-worker.test.ts cannot prove SKIP LOCKED semantics,
 * lease-clock arithmetic, or transactional atomicity.
 *
 * Gated on BACKFILL_TEST_PG_URL (same variable as the explorer's seam suite,
 * so one throwaway container serves both). Run locally with:
 *
 *   docker run -d --rm --name pg-workertest -e POSTGRES_PASSWORD=x \
 *     -e POSTGRES_DB=worker_test -p 127.0.0.1:5441:5432 postgres:16
 *   BACKFILL_TEST_PG_URL=postgres://postgres:x@127.0.0.1:5441/worker_test \
 *     npx vitest run apps/indexer/src/backfill-worker.pg.test.ts
 */
const PG_URL = process.env.BACKFILL_TEST_PG_URL
// FAIL CLOSED: this suite creates and DROPs production-named tables in
// whatever database the URL references. Refuse anything whose database name
// does not contain "test", so a mistyped staging/prod URL cannot lose data.
const DB_NAME = (() => {
  try {
    return PG_URL ? new URL(PG_URL).pathname.replace(/^\//, '') : ''
  } catch {
    return ''
  }
})()
const DISPOSABLE = /test/.test(DB_NAME)
// The worker functions take a Db handle; route a dedicated pooled handle at
// the fixture via getDb's env-var indirection (pool > 1, so the concurrency
// tests race on genuinely separate connections).
if (PG_URL && DISPOSABLE) process.env.BACKFILL_WORKER_TEST_DB = PG_URL

import {
  backfillPressure,
  claimNextEntity,
  processOnePage,
  releaseClaim,
  reservePage,
  type WorkerDb,
} from './backfill-worker'
import { cfg } from './backfill-budget'
import type { ProviderAdapter, ProviderTx, ProviderTokenTransfer } from '@altscan/providers'

const TABLES =
  'backfill_watermarks, backfill_budget, backfill_address_txs, backfill_token_transfers'

describe.skipIf(!PG_URL)('backfill claim — real Postgres', () => {
  const raw = createMaintenanceConnection(PG_URL as string)
  const db = getDb('BACKFILL_WORKER_TEST_DB')

  beforeAll(async () => {
    if (!DISPOSABLE) {
      throw new Error(
        `refusing to run: BACKFILL_TEST_PG_URL database "${DB_NAME}" is not disposable — ` +
          `the name must contain "test" (this suite drops production-named tables)`,
      )
    }
    await raw.unsafe(`DROP TABLE IF EXISTS ${TABLES}`)
    // DDL mirrors apps/indexer/src/ensure-schema.ts (the shipped runtime DDL).
    await raw.unsafe(`
      CREATE TABLE backfill_watermarks (
        id                       SERIAL PRIMARY KEY,
        entity_type              VARCHAR(24) NOT NULL,
        entity_id                VARCHAR(42) NOT NULL,
        status                   VARCHAR(12) NOT NULL DEFAULT 'pending',
        backfilled_through_block BIGINT,
        oldest_cursor            TEXT,
        rows_written             INTEGER NOT NULL DEFAULT 0,
        attempts                 INTEGER NOT NULL DEFAULT 0,
        last_attempt_at          TIMESTAMPTZ,
        last_error               TEXT,
        created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT backfill_watermarks_entity_unique UNIQUE (entity_type, entity_id)
      )`)
    await raw.unsafe(`
      CREATE TABLE backfill_budget (
        bucket_hour TIMESTAMPTZ PRIMARY KEY,
        pages_used  INTEGER NOT NULL DEFAULT 0
      )`)
    await raw.unsafe(`
      CREATE TABLE backfill_address_txs (
        address         VARCHAR(42) NOT NULL,
        tx_hash         VARCHAR(66) NOT NULL,
        block_number    BIGINT NOT NULL,
        block_timestamp TIMESTAMPTZ NOT NULL,
        from_address    VARCHAR(42) NOT NULL,
        to_address      VARCHAR(42),
        value           NUMERIC(78,0) NOT NULL DEFAULT 0,
        category        VARCHAR(64),
        summary         TEXT,
        possible_spam   BOOLEAN NOT NULL DEFAULT false,
        failed          BOOLEAN,
        PRIMARY KEY (address, tx_hash)
      )`)
    await raw.unsafe(`
      CREATE TABLE backfill_token_transfers (
        scope_address   VARCHAR(42) NOT NULL,
        tx_hash         VARCHAR(66) NOT NULL,
        log_index       INTEGER NOT NULL,
        token_address   VARCHAR(42) NOT NULL,
        from_address    VARCHAR(42) NOT NULL,
        to_address      VARCHAR(42) NOT NULL,
        value           NUMERIC(78,0) NOT NULL DEFAULT 0,
        value_formatted TEXT,
        token_symbol    VARCHAR(64),
        token_decimals  INTEGER,
        block_number    BIGINT NOT NULL,
        block_timestamp TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (scope_address, tx_hash, log_index)
      )`)
  })

  beforeEach(async () => {
    await raw.unsafe(`TRUNCATE ${TABLES}`)
  })

  afterAll(async () => {
    // Runs even when beforeAll threw the disposability error — never DROP on a
    // database we refused to touch.
    if (DISPOSABLE) await raw.unsafe(`DROP TABLE IF EXISTS ${TABLES}`)
    await raw.end({ timeout: 5 })
  })

  /** Seed one watermark row; interval strings offset the clocks from now(). */
  async function seed(over: {
    entity?: string
    type?: string
    status?: string
    attemptAgoSec?: number | null
    createdAgoSec?: number
    rowsWritten?: number
    attempts?: number
  }) {
    const {
      entity = '0x' + 'a'.repeat(40),
      type = 'address_txs',
      status = 'pending',
      attemptAgoSec = null,
      createdAgoSec = 0,
      rowsWritten = 0,
      attempts = 0,
    } = over
    await raw.unsafe(`
      INSERT INTO backfill_watermarks
        (entity_type, entity_id, status, rows_written, attempts, last_attempt_at, created_at)
      VALUES
        ('${type}', '${entity}', '${status}', ${rowsWritten}, ${attempts},
         ${attemptAgoSec === null ? 'NULL' : `now() - interval '${attemptAgoSec} seconds'`},
         now() - interval '${createdAgoSec} seconds')`)
  }

  it('returns null on an empty queue', async () => {
    expect(await claimNextEntity(db)).toBeNull()
  })

  it('two concurrent claims yield exactly one winner', async () => {
    await seed({ status: 'pending' })
    const [a, b] = await Promise.all([claimNextEntity(db), claimNextEntity(db)])
    const winners = [a, b].filter(Boolean)
    expect(winners.length).toBe(1)
    expect(winners[0]!.status).toBe('running')
  })

  it('R2: reclaims a running row whose lease has expired, renewing the lease', async () => {
    await seed({ status: 'running', attemptAgoSec: 600 }) // lease is 300s
    const claimed = await claimNextEntity(db)
    expect(claimed).not.toBeNull()
    expect(claimed!.status).toBe('running')
    expect(new Date(claimed!.last_attempt_at as unknown as string).getTime()).toBeGreaterThan(
      Date.now() - 5000,
    )
  })

  it('R2: does NOT reclaim a running row inside its lease', async () => {
    await seed({ status: 'running', attemptAgoSec: 0 })
    expect(await claimNextEntity(db)).toBeNull()
  })

  it('R6: prefers partial over pending even when pending is older and NULL-clocked', async () => {
    await seed({ entity: '0x' + 'b'.repeat(40), status: 'pending', attemptAgoSec: null, createdAgoSec: 3600 })
    await seed({ entity: '0x' + 'c'.repeat(40), status: 'partial', attemptAgoSec: 60, rowsWritten: 50 })
    const claimed = await claimNextEntity(db)
    expect(claimed!.entity_id).toBe('0x' + 'c'.repeat(40))
  })

  it('bucket exclusion: a hot bucket cannot starve the other — its partial rows are simply ineligible', async () => {
    // Without exclusion the hot partial transfer outranks the cold pending
    // address (partial-first ordering) on every poll, forever.
    await seed({ entity: '0x' + 'b'.repeat(40), type: 'token_transfers', status: 'partial', attemptAgoSec: 60, rowsWritten: 50 })
    await seed({ entity: '0x' + 'c'.repeat(40), type: 'address_txs', status: 'pending', attemptAgoSec: null })
    const claimed = await claimNextEntity(db, ['token_transfers'])
    expect(claimed).not.toBeNull()
    expect(claimed!.entity_type).toBe('address_txs')
    expect(claimed!.entity_id).toBe('0x' + 'c'.repeat(40))
  })

  it('error rows are not claimable inside their cooldown, and are after it', async () => {
    await seed({ entity: '0x' + 'd'.repeat(40), status: 'error', attempts: 3, attemptAgoSec: 0 })
    expect(await claimNextEntity(db)).toBeNull() // 2^3 = 8s cooldown, 0s elapsed

    await raw.unsafe(`
      UPDATE backfill_watermarks
      SET last_attempt_at = now() - interval '10 seconds'
      WHERE entity_id = '0x${'d'.repeat(40)}'`)
    const claimed = await claimNextEntity(db)
    expect(claimed).not.toBeNull()
    expect(claimed!.entity_id).toBe('0x' + 'd'.repeat(40))
  })

  // pow(2, attempts) is evaluated BEFORE LEAST caps it, and float8 overflows at
  // 2^1024 — Postgres raises "value out of range: overflow" for the whole claim
  // SELECT, so ONE row that has failed 1024+ times stalls every entity. Prod ETH
  // sat in exactly that 15s retry loop from ~2026-08-30 to 09-07. The cooldown
  // must saturate at its cap for any attempts, and the other rows must still claim.
  it('a row with 1024+ attempts neither errors the claim nor blocks other rows', async () => {
    await seed({ entity: '0x' + 'e'.repeat(40), status: 'error', attempts: 2000, attemptAgoSec: 0 })
    await seed({ entity: '0x' + 'f'.repeat(40), status: 'pending' })
    // The fresh pending row is claimable — the poisoned row must not throw.
    const first = await claimNextEntity(db)
    expect(first?.entity_id).toBe('0x' + 'f'.repeat(40))
    expect(await claimNextEntity(db)).toBeNull()
    // Past the capped cooldown it STILL must not claim — 2000 attempts is far
    // beyond the give-up bound. This assertion used to expect the row BACK,
    // which is what a permanent retry loop looks like: four such rows were the
    // entire upstream-5xx population in prod on 2026-09-09, one at 1,079
    // attempts. The overflow cap (LEAST(attempts, 11)) is still what keeps this
    // SELECT from raising; the bound is what keeps the row from retrying forever.
    await raw.unsafe(`
      UPDATE backfill_watermarks
      SET last_attempt_at = now() - interval '1801 seconds'
      WHERE entity_id = '0x${'e'.repeat(40)}'`)
    expect(await claimNextEntity(db)).toBeNull()
  })

  it('gives up AT maxAttempts, but a row one below it still retries', async () => {
    // The negative case alone would pass if the bound were off-by-one in the
    // blocking direction, or if it silently froze every error row.
    await seed({ entity: '0x' + '1'.repeat(40), status: 'error', attempts: cfg.maxAttempts, attemptAgoSec: 4000 })
    await seed({ entity: '0x' + '2'.repeat(40), status: 'error', attempts: cfg.maxAttempts - 1, attemptAgoSec: 4000 })
    const claimed = await claimNextEntity(db)
    expect(claimed?.entity_id).toBe('0x' + '2'.repeat(40)) // below the bound: still retries
    expect(await claimNextEntity(db)).toBeNull()            // at the bound: given up
  })

  it('releaseClaim hands a running row back to pending/partial, and only a running row', async () => {
    await seed({ status: 'pending' })
    const claimed = (await claimNextEntity(db))!
    await releaseClaim(db, claimed)
    let [row] = await raw.unsafe(`SELECT status FROM backfill_watermarks WHERE id = ${claimed.id}`)
    expect(row.status).toBe('pending')

    await raw.unsafe(`UPDATE backfill_watermarks SET status = 'complete' WHERE id = ${claimed.id}`)
    await releaseClaim(db, claimed) // guard: must not clobber a non-running status
    ;[row] = await raw.unsafe(`SELECT status FROM backfill_watermarks WHERE id = ${claimed.id}`)
    expect(row.status).toBe('complete')
  })

  // ── Task 2.4: crash-resume + idempotency ──

  const ENTITY = '0x' + 'e'.repeat(40)
  // O1: provider hashes arrive in whatever case the vendor emits; the cache
  // must store them lowercase or the serve path's keyset/exclusion compares break.
  const MIXED_HASHES = ['0xAbC1' + '0'.repeat(60), '0xAbC2' + '0'.repeat(60), '0xAbC3' + '0'.repeat(60)]

  const historyTx = (hash: string, block: number): ProviderTx => ({
    hash,
    blockNumber: String(block),
    blockTimestamp: '2026-07-01T00:00:00.000Z',
    fromAddress: '0xf',
    toAddress: '0xt',
    value: '1',
    gasPrice: '0',
    gasUsed: '0',
    category: 'send',
    summary: 's',
    possibleSpam: false,
    erc20Transfers: [],
  })

  const HISTORY_PAGE = {
    ok: true as const,
    data: {
      txs: [historyTx(MIXED_HASHES[0], 120), historyTx(MIXED_HASHES[1], 119), historyTx(MIXED_HASHES[2], 118)],
      cursor: 'more',
      totalTxs: 3,
    },
  }
  const historyProvider = { kind: 'fake', getAddressHistory: async () => HISTORY_PAGE } as unknown as ProviderAdapter

  /** Wrap the real db so the SECOND statement inside the page transaction (the
   *  watermark UPDATE) throws — modelling a crash between the row insert and
   *  the cursor advance, inside a genuine Postgres transaction. */
  function watermarkThrowingDb(): WorkerDb {
    return {
      execute: db.execute.bind(db),
      transaction: (fn: (tx: { execute: (q: unknown) => Promise<unknown> }) => Promise<unknown>) =>
        db.transaction((tx) => {
          let calls = 0
          return fn({
            execute: (q: unknown) => {
              if (++calls === 2) throw new Error('injected watermark failure')
              return tx.execute(q as never)
            },
          }) as never
        }),
    } as unknown as WorkerDb
  }

  it('R2: a thrown watermark UPDATE rolls back the rows too — no torn page', async () => {
    await seed({ entity: ENTITY, status: 'pending' })
    const claimed = (await claimNextEntity(db))!

    // The page no longer rethrows: a failed write is RECOVERED into 'error' so
    // it burns an attempt and arms the claim cooldown. R2 atomicity is
    // unchanged and is what the row/cursor assertions below still prove.
    await expect(processOnePage(watermarkThrowingDb(), historyProvider, claimed)).resolves.toBe(
      'error',
    )

    const [{ n }] = await raw.unsafe(
      `SELECT count(*)::int AS n FROM backfill_address_txs WHERE address = '${ENTITY}'`,
    )
    expect(n).toBe(0)
    const [wm] = await raw.unsafe(
      `SELECT oldest_cursor, rows_written, status, attempts, last_error
       FROM backfill_watermarks WHERE id = ${claimed.id}`,
    )
    expect(wm.oldest_cursor).toBeNull()
    expect(wm.rows_written).toBe(0)
    // The recovery UPDATE committed even though the page transaction rolled
    // back — it runs on the outer db, not the transaction handle.
    expect(wm.status).toBe('error')
    expect(wm.attempts).toBe(1)
    expect(wm.last_error).toContain('injected watermark failure')
  })

  it('R2: the re-claimed page then lands exactly once, lowercase, cursor advanced', async () => {
    await seed({ entity: ENTITY, status: 'pending' })
    const claimed = (await claimNextEntity(db))!
    await expect(processOnePage(watermarkThrowingDb(), historyProvider, claimed)).resolves.toBe(
      'error',
    )

    // The failed claim is now 'error' with attempts=1, so it waits out
    // LEAST(pow(2,1), 1800) = 2s rather than a full lease. Backdating past both
    // bounds makes it claimable either way — re-claim and re-page.
    await raw.unsafe(
      `UPDATE backfill_watermarks SET last_attempt_at = now() - interval '600 seconds' WHERE id = ${claimed.id}`,
    )
    const reclaimed = (await claimNextEntity(db))!
    expect(reclaimed.id).toBe(claimed.id)
    expect(reclaimed.rows_written).toBe(0) // the rollback preserved the pre-crash value

    expect(await processOnePage(db, historyProvider, reclaimed)).toBe('partial')

    const rows = (await raw.unsafe(
      `SELECT tx_hash FROM backfill_address_txs WHERE address = '${ENTITY}' ORDER BY tx_hash`,
    )) as unknown as { tx_hash: string }[]
    expect(rows.map((r) => r.tx_hash)).toEqual(
      [...MIXED_HASHES].map((h) => h.toLowerCase()).sort(),
    )
    const [wm] = await raw.unsafe(
      `SELECT oldest_cursor, rows_written, backfilled_through_block, status, attempts, last_error
       FROM backfill_watermarks WHERE id = ${claimed.id}`,
    )
    expect(wm.oldest_cursor).toBe('more')
    expect(wm.rows_written).toBe(3)
    expect(Number(wm.backfilled_through_block)).toBe(118)
    expect(wm.status).toBe('partial')
    expect(wm.attempts).toBe(0)
    expect(wm.last_error).toBeNull()
  })

  it('re-paging an identical page dedups on the PK but still advances the cap counter', async () => {
    await seed({ entity: ENTITY, status: 'pending' })
    const claimed = (await claimNextEntity(db))!
    expect(await processOnePage(db, historyProvider, claimed)).toBe('partial')
    // Re-claim (the fence refuses a re-page under a spent lease — by design),
    // then process the identical provider page again.
    const again = (await claimNextEntity(db))!
    expect(again.rows_written).toBe(3)
    expect(await processOnePage(db, historyProvider, again)).toBe('partial')

    const [{ n }] = await raw.unsafe(
      `SELECT count(*)::int AS n FROM backfill_address_txs WHERE address = '${ENTITY}'`,
    )
    expect(n).toBe(3) // PK dedup — not 6
    const [wm] = await raw.unsafe(
      `SELECT rows_written FROM backfill_watermarks WHERE id = ${claimed.id}`,
    )
    expect(wm.rows_written).toBe(6) // intentional: the cap bounds provider WORK, not stored rows
  })

  it('an errored entity recovers through the cooldown to partial on the next good page', async () => {
    await seed({ entity: ENTITY, status: 'error', attempts: 1, attemptAgoSec: 10 }) // 2^1=2s cooldown elapsed
    const claimed = (await claimNextEntity(db))!
    expect(claimed.status).toBe('running')
    expect(await processOnePage(db, historyProvider, claimed)).toBe('partial')
    const [wm] = await raw.unsafe(
      `SELECT status, attempts, last_error FROM backfill_watermarks WHERE id = ${claimed.id}`,
    )
    expect(wm.status).toBe('partial')
    expect(wm.attempts).toBe(0)
    expect(wm.last_error).toBeNull()
  })

  const transfer = (hash: string, logIndex: string | null, block: number): ProviderTokenTransfer => ({
    txHash: hash,
    logIndex,
    blockNumber: String(block),
    blockTimestamp: '2026-07-01T00:00:00.000Z',
    fromAddress: '0xf',
    toAddress: '0xt',
    tokenAddress: '0xtok',
    tokenName: 'T',
    tokenSymbol: 'TKN',
    tokenDecimals: '18',
    value: '5',
    valueFormatted: '0.000005',
  })

  it('O1/R3: a clean transfers page lands with provider log_index identity, hashes lowercase', async () => {
    const provider = {
      kind: 'fake',
      getAddressTokenTransfers: async () => ({
        ok: true as const,
        data: {
          transfers: [
            transfer(MIXED_HASHES[0], '292', 120),
            transfer(MIXED_HASHES[0], '289', 120), // same tx, second transfer — the R3 case
          ],
          cursor: null,
        },
      }),
    } as unknown as ProviderAdapter

    await raw.unsafe(`
      INSERT INTO backfill_watermarks (entity_type, entity_id, status)
      VALUES ('token_transfers', '${ENTITY}', 'pending')`)
    const claimed = (await claimNextEntity(db))!
    expect(await processOnePage(db, provider, claimed)).toBe('complete')

    const rows = (await raw.unsafe(
      `SELECT tx_hash, log_index FROM backfill_token_transfers WHERE scope_address = '${ENTITY}' ORDER BY log_index`,
    )) as unknown as { tx_hash: string; log_index: number }[]
    expect(rows.map((r) => [r.tx_hash, r.log_index])).toEqual([
      [MIXED_HASHES[0].toLowerCase(), 289],
      [MIXED_HASHES[0].toLowerCase(), 292],
    ])
    const [wm] = await raw.unsafe(
      `SELECT rows_written, status FROM backfill_watermarks WHERE id = ${claimed.id}`,
    )
    expect(wm.rows_written).toBe(2)
  })

  // drizzle >= 0.44 rethrows the driver error as "Failed query: <sql> params: …",
  // so last_error has to be built from its cause or it records the statement.
  it('a page write Postgres rejects records the reason in last_error, not the statement', async () => {
    const provider = {
      kind: 'fake',
      getAddressTokenTransfers: async () => ({
        ok: true as const,
        data: { transfers: [transfer(`0x${'a'.repeat(70)}`, '1', 120)], cursor: null }, // tx_hash is VARCHAR(66)
      }),
    } as unknown as ProviderAdapter

    await raw.unsafe(`
      INSERT INTO backfill_watermarks (entity_type, entity_id, status)
      VALUES ('token_transfers', '${ENTITY}', 'pending')`)
    const claimed = (await claimNextEntity(db))!
    expect(await processOnePage(db, provider, claimed)).toBe('error')

    const [wm] = await raw.unsafe(
      `SELECT status, attempts, last_error FROM backfill_watermarks WHERE id = ${claimed.id}`,
    )
    expect(wm.status).toBe('error')
    expect(wm.attempts).toBe(1)
    expect(wm.last_error).toContain('value too long for type character varying(66)')
    expect(wm.last_error).not.toContain('Failed query')
  })

  it('O1 all-or-skip: a page with an unusable log_index caps the entity, writes nothing, keeps the cursor', async () => {
    // Advancing past a skipped row would punch a permanent hole in the cached
    // tail (serve resumes from oldest_cursor, or stops at complete). Capping
    // with the INCOMING cursor makes the provider serve this page onward.
    const provider = {
      kind: 'fake',
      getAddressTokenTransfers: async () => ({
        ok: true as const,
        data: {
          transfers: [
            transfer(MIXED_HASHES[0], '292', 120),
            transfer(MIXED_HASHES[1], null, 119), // unusable — page must not be cached
          ],
          cursor: 'deeper',
        },
      }),
    } as unknown as ProviderAdapter

    await raw.unsafe(`
      INSERT INTO backfill_watermarks (entity_type, entity_id, status, rows_written, oldest_cursor)
      VALUES ('token_transfers', '${ENTITY}', 'partial', 26, 'page-n-cursor')`)
    const claimed = (await claimNextEntity(db))!
    expect(await processOnePage(db, provider, claimed)).toBe('capped')

    const [{ n }] = await raw.unsafe(
      `SELECT count(*)::int AS n FROM backfill_token_transfers WHERE scope_address = '${ENTITY}'`,
    )
    expect(n).toBe(0)
    const [wm] = await raw.unsafe(
      `SELECT status, oldest_cursor, rows_written FROM backfill_watermarks WHERE id = ${claimed.id}`,
    )
    expect(wm.status).toBe('capped')
    expect(wm.oldest_cursor).toBe('page-n-cursor') // NOT advanced to 'deeper'
    expect(wm.rows_written).toBe(26)
  })

  it('fence: a zombie claimant cannot overwrite a newer claim, and its page rolls back', async () => {
    await seed({ entity: ENTITY, status: 'pending' })
    const zombie = (await claimNextEntity(db))!
    // A newer worker reclaims: re-stamp the lease (what a later claim does).
    await raw.unsafe(`
      UPDATE backfill_watermarks
      SET last_attempt_at = date_trunc('milliseconds', now() + interval '5 milliseconds')
      WHERE id = ${zombie.id}`)

    expect(await processOnePage(db, historyProvider, zombie)).toBe('lease_lost')

    const [{ n }] = await raw.unsafe(
      `SELECT count(*)::int AS n FROM backfill_address_txs WHERE address = '${ENTITY}'`,
    )
    expect(n).toBe(0) // the zombie's rows rolled back with its refused watermark write
    const [wm] = await raw.unsafe(
      `SELECT status, oldest_cursor, rows_written FROM backfill_watermarks WHERE id = ${zombie.id}`,
    )
    expect(wm.status).toBe('running') // the newer claim's state is untouched
    expect(wm.oldest_cursor).toBeNull()
    expect(wm.rows_written).toBe(0)
  })

  it('error transitions reset the retry clock so cooldowns measure from the failure', async () => {
    await seed({ entity: ENTITY, status: 'pending' })
    const claimed = (await claimNextEntity(db))!
    const boom = {
      kind: 'fake',
      getAddressHistory: async () => {
        throw new Error('slow provider blew up')
      },
    } as unknown as ProviderAdapter
    expect(await processOnePage(db, boom, claimed)).toBe('error')
    const [wm] = await raw.unsafe(
      `SELECT status, attempts, extract(epoch from now() - last_attempt_at) AS age
       FROM backfill_watermarks WHERE id = ${claimed.id}`,
    )
    expect(wm.status).toBe('error')
    expect(wm.attempts).toBe(1)
    expect(Number(wm.age)).toBeLessThan(2) // stamped at failure time, not claim time
  })

  // ── Invariant #3 (R4): the budget is only testable against a real counter ──

  it('R4: two concurrent reserves at cap-1 admit exactly one', async () => {
    await raw.unsafe(`
      INSERT INTO backfill_budget (bucket_hour, pages_used)
      VALUES (date_trunc('hour', now()), ${cfg.maxPagesPerHour - 1})`)
    const [a, b] = await Promise.all([reservePage(db), reservePage(db)])
    expect([a, b].filter(Boolean).length).toBe(1)
    const [row] = await raw.unsafe(`SELECT pages_used FROM backfill_budget`)
    expect(row.pages_used).toBe(cfg.maxPagesPerHour)
  })

  it('R4: the first reserve of an hour inserts the bucket at 1', async () => {
    expect(await reservePage(db)).toBe(true)
    const [row] = await raw.unsafe(`SELECT pages_used FROM backfill_budget`)
    expect(row.pages_used).toBe(1)
  })

  it('R5: backfillPressure runs its real query quietly on a tiny database', async () => {
    expect(await backfillPressure(db)).toBeNull()
  })
})
