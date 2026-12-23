/**
 * Idempotent schema bootstrap for BNB Chain indexer.
 * Creates all tables and indexes using IF NOT EXISTS so it is safe
 * to call on every startup — either a fresh DB or an existing one.
 */
import { indexerConfig } from './config-instance'
import { getDb, dbErrorMessage, unwrapDbError, schema } from './db'
import { sql } from 'drizzle-orm'
import { getChainConfig, type WhaleConfig } from '@altscan/chain-config'

export async function ensureSchema(): Promise<void> {
  const db = getDb()
  console.log('[indexer] Ensuring BNB schema...')

  // Enums (idempotent via DO…EXCEPTION pattern)
  // Values come from the schema's pgEnums (one definition). CREATE TYPE is skipped when the
  // type exists, so adding a value to an enum later still needs an ALTER TYPE here.
  for (const e of [schema.tokenTypeEnum, schema.validatorStatusEnum, schema.verifySourceEnum]) {
    const values = e.enumValues.map((v) => `'${v}'`).join(',')
    await db.execute(sql.raw(`DO $$ BEGIN CREATE TYPE ${e.enumName} AS ENUM (${values}); EXCEPTION WHEN duplicate_object THEN NULL; END $$`))
  }

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS blocks (
      number           BIGINT PRIMARY KEY,
      hash             VARCHAR(66) UNIQUE NOT NULL,
      parent_hash      VARCHAR(66) NOT NULL,
      timestamp        TIMESTAMPTZ NOT NULL,
      miner            VARCHAR(42) NOT NULL,
      gas_used         BIGINT NOT NULL DEFAULT 0,
      gas_limit        BIGINT NOT NULL DEFAULT 0,
      base_fee_per_gas NUMERIC(36,0),
      tx_count         INTEGER NOT NULL DEFAULT 0,
      size             INTEGER NOT NULL DEFAULT 0
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS transactions (
      hash          VARCHAR(66) PRIMARY KEY,
      block_number  BIGINT NOT NULL REFERENCES blocks(number),
      from_address  VARCHAR(42) NOT NULL,
      to_address    VARCHAR(42),
      value         NUMERIC(78,18) NOT NULL DEFAULT 0,
      gas           BIGINT NOT NULL DEFAULT 0,
      gas_price     NUMERIC(36,0) NOT NULL DEFAULT 0,
      gas_used      BIGINT NOT NULL DEFAULT 0,
      input         TEXT NOT NULL DEFAULT '0x',
      status        BOOLEAN NOT NULL DEFAULT true,
      method_id     VARCHAR(10),
      tx_index      INTEGER NOT NULL DEFAULT 0,
      nonce         INTEGER,
      tx_type       INTEGER,
      timestamp     TIMESTAMPTZ NOT NULL
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS addresses (
      address     VARCHAR(42) PRIMARY KEY,
      tx_count    INTEGER NOT NULL DEFAULT 0,
      label       VARCHAR(255),
      first_seen  TIMESTAMPTZ,
      last_seen   TIMESTAMPTZ
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS token_transfers (
      tx_hash       VARCHAR(66) NOT NULL,
      log_index     INTEGER NOT NULL DEFAULT 0,
      token_address VARCHAR(42) NOT NULL,
      from_address  VARCHAR(42) NOT NULL,
      to_address    VARCHAR(42) NOT NULL,
      value         NUMERIC(78,0) NOT NULL DEFAULT 0,
      token_id      NUMERIC(78,0),
      block_number  BIGINT NOT NULL,
      timestamp     TIMESTAMPTZ NOT NULL,
      UNIQUE (tx_hash, log_index)
    )
  `))

  // internal_transactions is RANGE-partitioned by block_number from its FIRST row,
  // on both chains. It is sized like token_transfers (measured 2026-09-07 at
  // 0.87× of it on ETH, 0.23× on BSC) and the only retention that hands disk back
  // to the OS is DROP PARTITION — the `addresses` table is what unbounded growth
  // looks like. The unique carries the partition key, which is the one shape a
  // partitioned table can enforce; with onConflictDoNothing() a replay is a no-op,
  // and the outgoing deploy generation never writes here so it cannot collide.
  // No surrogate id: token_transfers' int4 sequence overflowed on BNB once.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS internal_transactions (
      tx_hash       VARCHAR(66) NOT NULL,
      trace_address VARCHAR(128) NOT NULL,
      from_address  VARCHAR(42) NOT NULL,
      to_address    VARCHAR(42),
      value         NUMERIC(78,0) NOT NULL,
      call_type     VARCHAR(12) NOT NULL,
      block_number  BIGINT NOT NULL,
      timestamp     TIMESTAMPTZ NOT NULL,
      UNIQUE (block_number, tx_hash, trace_address)
    ) PARTITION BY RANGE (block_number)
  `))
  // Parent indexes: every partition ensureInternalTxPartitions creates inherits
  // them. Existence-checked first — CREATE INDEX IF NOT EXISTS on a partitioned
  // parent still takes a lock on every child even when it is a no-op, the same
  // trap addColumnIfMissing avoids.
  for (const [name, columns] of [
    ['itx_tx_idx', 'tx_hash'],
    ['itx_from_ts_idx', 'from_address, timestamp DESC'],
    ['itx_to_ts_idx', 'to_address, timestamp DESC'],
  ] as const) {
    if (await relationExists(name)) continue
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS ${name} ON internal_transactions (${columns})`))
  }

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS tokens (
      address      VARCHAR(42) PRIMARY KEY,
      name         VARCHAR(255) NOT NULL,
      symbol       VARCHAR(50) NOT NULL,
      decimals     INTEGER NOT NULL DEFAULT 18,
      type         token_type NOT NULL DEFAULT 'BEP20',
      total_supply NUMERIC(78,0) NOT NULL DEFAULT 0,
      holder_count INTEGER NOT NULL DEFAULT 0,
      logo_url     TEXT
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS logs (
      id           SERIAL PRIMARY KEY,
      tx_hash      VARCHAR(66) NOT NULL,
      log_index    INTEGER NOT NULL,
      address      VARCHAR(42) NOT NULL,
      topic0       VARCHAR(66),
      topic1       VARCHAR(66),
      topic2       VARCHAR(66),
      topic3       VARCHAR(66),
      data         TEXT NOT NULL DEFAULT '0x',
      block_number BIGINT NOT NULL,
      UNIQUE (tx_hash, log_index)
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS token_balances (
      token_address  VARCHAR(42) NOT NULL,
      holder_address VARCHAR(42) NOT NULL,
      balance        NUMERIC(78,0) NOT NULL DEFAULT 0,
      UNIQUE (token_address, holder_address)
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS contracts (
      address          VARCHAR(42) PRIMARY KEY,
      bytecode         TEXT NOT NULL DEFAULT '0x',
      abi              JSONB,
      source_code      TEXT,
      compiler_version VARCHAR(50),
      verified_at      TIMESTAMPTZ,
      verify_source    verify_source,
      license          VARCHAR(100),
      contract_name    TEXT,
      verify_match     TEXT
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS dex_trades (
      id           SERIAL PRIMARY KEY,
      tx_hash      VARCHAR(66) NOT NULL,
      log_index    INTEGER,
      dex          VARCHAR(50) NOT NULL,
      pair_address VARCHAR(42) NOT NULL,
      token_in     VARCHAR(42) NOT NULL,
      token_out    VARCHAR(42) NOT NULL,
      amount_in    NUMERIC(78,0) NOT NULL DEFAULT 0,
      amount_out   NUMERIC(78,0) NOT NULL DEFAULT 0,
      maker        VARCHAR(42) NOT NULL,
      block_number BIGINT NOT NULL,
      timestamp    TIMESTAMPTZ NOT NULL
    )
  `))

  // Webhook delivery ledger — what makes a webhook fire AT MOST ONCE per block.
  //
  // notifyWebhooks already batches to one POST per webhook per block, so the
  // remaining hazard is not amplification but REPETITION: re-processing a block
  // re-delivers its payload to every matching webhook, and a consumer that
  // credits a balance or forwards an alert has no way to tell the copy from the
  // original. The primary key IS the idempotency key — a claim that conflicts
  // means someone already delivered this (webhook, block).
  //
  // Keyed on the block HASH, not just its number. A reorg replaces height N with
  // a DIFFERENT block N, and that replacement is a genuinely new event its
  // subscribers must see — under a (webhook_id, block_number) key the orphaned
  // block's claim would suppress the canonical block's notification outright.
  // block_number is kept alongside so retention can prune by height.
  //
  // Pruned by retention on the same cutoff as the other refetchable bodies (see
  // BODY_PRUNE_OPS), so it cannot grow without bound.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      webhook_id   INTEGER NOT NULL,
      block_hash   VARCHAR(66) NOT NULL,
      block_number BIGINT  NOT NULL,
      delivered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (webhook_id, block_hash)
    )
  `))
  await db.execute(sql.raw(
    `CREATE INDEX IF NOT EXISTS webhook_deliveries_block_idx ON webhook_deliveries (block_number)`,
  ))
  // CREATE TABLE IF NOT EXISTS does NOT reshape a table that already exists. An
  // environment that ran an earlier build of this table (keyed on block_number,
  // no block_hash) would keep that shape, every claim would reference a missing
  // column, and the fail-closed claim path would then suppress webhooks entirely
  // and silently. Add the column and the real key explicitly so the table
  // converges regardless of which build created it.
  await addColumnIfMissing('webhook_deliveries', 'block_hash', 'VARCHAR(66)')
  await db.execute(sql.raw(`
    CREATE UNIQUE INDEX IF NOT EXISTS webhook_deliveries_hash_key
      ON webhook_deliveries (webhook_id, block_hash) WHERE block_hash IS NOT NULL
  `))
  // Adding the hash key is not enough on its own: a table created in the earlier
  // shape still carries PRIMARY KEY (webhook_id, block_number), and that key is
  // exactly what breaks reorgs. The replacement block at height N has a new hash
  // but the SAME number, so its claim satisfies the hash key and then violates
  // the legacy one — an error the hash-specific ON CONFLICT does not catch, which
  // drops into the fail-closed path and silently suppresses the canonical block's
  // notification. Drop it so the constraint set matches the intended key.
  try {
    const legacy = await db.execute(sql.raw(`
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      WHERE t.relname = 'webhook_deliveries'
        AND c.contype IN ('p', 'u')
        AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
               FROM unnest(c.conkey) k
               JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k)
            = ARRAY['block_number','webhook_id']
    `))
    for (const row of Array.from(legacy)) {
      const name = (row as Record<string, unknown>).conname as string
      console.log(`[indexer] dropping legacy webhook_deliveries key ${name} (blocks reorg re-delivery)`)
      await db.execute(sql.raw(`ALTER TABLE webhook_deliveries DROP CONSTRAINT IF EXISTS "${name}"`))
    }
  } catch (err) {
    console.error('[indexer] legacy webhook_deliveries key check skipped:', unwrapDbError(err))
  }

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS validators (
      address      VARCHAR(42) PRIMARY KEY,
      moniker      VARCHAR(255) NOT NULL,
      voting_power NUMERIC(36,0) NOT NULL DEFAULT 0,
      commission   NUMERIC(5,4),
      uptime       NUMERIC(5,4) NOT NULL DEFAULT 0,
      status       validator_status NOT NULL DEFAULT 'active',
      updated_at   TIMESTAMPTZ NOT NULL
    )
  `))
  // Commission is NULL when StakeHub could not be read (validator-syncer). Tables
  // created before that were NOT NULL DEFAULT 0, which made "unknown" a real-looking
  // 0%. Dropping NOT NULL is safe under deploy overlap: the outgoing binary always
  // writes an explicit commission, and every reader treats the column as optional.
  await dropNotNullIfSet('validators', 'commission')

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS gas_history (
      id           SERIAL PRIMARY KEY,
      slow         NUMERIC(36,0) NOT NULL DEFAULT 0,
      standard     NUMERIC(36,0) NOT NULL DEFAULT 0,
      fast         NUMERIC(36,0) NOT NULL DEFAULT 0,
      base_fee     NUMERIC(36,0) NOT NULL DEFAULT 0,
      block_number BIGINT NOT NULL,
      timestamp    TIMESTAMPTZ NOT NULL
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS webhooks (
      id                SERIAL PRIMARY KEY,
      owner_address     VARCHAR(42) NOT NULL,
      url               TEXT NOT NULL,
      watch_address     VARCHAR(42),
      event_types       TEXT[] NOT NULL DEFAULT '{tx}',
      secret            VARCHAR(64),
      secret_enc        TEXT,
      active            BOOLEAN NOT NULL DEFAULT true,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_triggered_at TIMESTAMPTZ,
      fail_count        INTEGER NOT NULL DEFAULT 0
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id                  SERIAL PRIMARY KEY,
      key_hash            VARCHAR(64) UNIQUE NOT NULL,
      key_prefix          VARCHAR(12) NOT NULL,
      label               VARCHAR(255),
      owner_address       VARCHAR(42),
      requests_per_minute INTEGER NOT NULL DEFAULT 100,
      total_requests      BIGINT NOT NULL DEFAULT 0,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_used_at        TIMESTAMPTZ,
      active              BOOLEAN NOT NULL DEFAULT true
    )
  `))

  // Wallet watch: each owner's watched addresses (apps/explorer/lib/watch-addresses.ts caps them per
  // owner under an advisory lock). The address index serves matching a block's addresses against
  // every watchlist (Phase 2 webhooks); the primary key serves the per-owner reads.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS watch_addresses (
      owner_address VARCHAR(42) NOT NULL,
      address       VARCHAR(42) NOT NULL,
      label         VARCHAR(64),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (owner_address, address)
    )
  `))
  await db.execute(sql.raw(
    `CREATE INDEX IF NOT EXISTS watch_addresses_address_idx ON watch_addresses (address)`,
  ))

  // Single-row durable cursor for the async token_transfers writer.
  // transfers_durable_block = W: every block ≤ W has all its transfers committed.
  // It is the crash-safe resume point (see index.ts getResumeCursor + block-processor
  // writer). Seed at 0; index.ts initializes it to MAX(blocks.number) on first run.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS indexer_cursor (
      id                      INTEGER PRIMARY KEY DEFAULT 1,
      transfers_durable_block BIGINT NOT NULL DEFAULT 0,
      CONSTRAINT indexer_cursor_singleton CHECK (id = 1)
    )
  `))
  await db.execute(sql.raw(`INSERT INTO indexer_cursor (id, transfers_durable_block) VALUES (1, 0) ON CONFLICT (id) DO NOTHING`))

  // Deliberately-abandoned block ranges (the MAX_LAG_BLOCKS skip).
  //
  // The skip has always existed; until now it recorded NOTHING, so falling
  // behind cost correctness rather than freshness and did so invisibly —
  // ~92,000 blocks between 2026-08-04 and 08-11 with /api/health reporting "ok"
  // throughout. Recording the range makes the loss both alertable and, later,
  // backfillable.
  //
  // from_block is the PK: a range is identified by where it starts, so a retry
  // of the same skip is idempotent instead of inserting a duplicate. No serial
  // here — an int4 sequence overflow already took token_transfers down once.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS index_gaps (
      from_block BIGINT PRIMARY KEY,
      to_block   BIGINT NOT NULL,
      reason     TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      healed_at  TIMESTAMPTZ,
      CONSTRAINT index_gaps_range CHECK (to_block >= from_block)
    )
  `))
  // Heights the indexer has PROVEN unindexable and deliberately stepped over.
  //
  // Deliberately NOT a `reason` value on index_gaps, which is where this lived
  // first. index_gaps is keyed on from_block and its writers merge on conflict
  // (GREATEST on to_block, overwrite on reason), so two gaps that happen to start
  // at the same height silently become one: a bulk max_lag_skip landing on a
  // quarantine erases the quarantine's identity, and a quarantine landing on a
  // max_lag range relabels thousands of blocks as poison. Either direction breaks
  // the resume scan that depends on telling them apart. (codex P1, round 2.)
  //
  // They are genuinely different facts and now live apart: index_gaps records
  // "these blocks are missing" (a range, healable, drives completeness reporting),
  // while this records "this exact height was proven unindexable and skipped" (a
  // per-height decision that the resume scan must honour). Nothing merges here —
  // the height IS the key.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS poison_blocks (
      block_number BIGINT PRIMARY KEY,
      failures     INTEGER NOT NULL DEFAULT 0,
      recorded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `))

  // Durable heal progress. Blocks at or below heal_cursor have been re-indexed,
  // had the transfer queue DRAINED, and been re-verified — so healing survives a
  // crash. Without it, a crash after re-indexing but before the drain loses the
  // in-memory transfer queue while the block itself survives with a full
  // tx_count, and every content-based test would call it complete. Nothing
  // replays it, because the MAX_LAG skip already jumped the durable watermark
  // past this range. (codex P1, round 3.)
  await db.execute(sql.raw(`ALTER TABLE index_gaps ADD COLUMN IF NOT EXISTS heal_cursor BIGINT`))

  // Lease columns for the gap healer's atomic claim.
  //
  // healInflight is process-LOCAL, and Render rolling deploys overlap generations
  // for ~60-80s (measured, background workers included). Two healers would
  // otherwise select the same absent block before either inserted it and both run
  // processBlock — duplicating dex_trades (serial PK, no unique constraint),
  // double-delivering webhooks, and racing the transfer writer's delete-then-
  // reinsert. That is corruption strictly worse than having no healer.
  // (codex P1, round 7.)
  //
  // The owner column doubles as a fencing token: every heal write requires the
  // lease still be held BY THIS OWNER, so a process whose lease expired cannot
  // land a late write over the new owner's work.
  await db.execute(sql.raw(`ALTER TABLE index_gaps ADD COLUMN IF NOT EXISTS heal_lease_owner TEXT`))
  await db.execute(sql.raw(`ALTER TABLE index_gaps ADD COLUMN IF NOT EXISTS heal_lease_until TIMESTAMPTZ`))

  // Partial index: every read is "what is still missing?", and the healed rows
  // are the ones that accumulate.
  await db.execute(sql.raw(`
    CREATE INDEX IF NOT EXISTS index_gaps_unhealed_idx ON index_gaps (from_block) WHERE healed_at IS NULL
  `))

  // Runtime-editable explorer settings (admin console) — one JSONB doc per
  // namespace, written via the web app's /api/admin/settings, read at render time.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS explorer_settings (
      key        TEXT PRIMARY KEY,
      value      JSONB NOT NULL,
      version    INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS explorer_settings_audit (
      id         SERIAL PRIMARY KEY,
      key        TEXT NOT NULL,
      value      JSONB NOT NULL,
      version    INTEGER NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT
    )
  `))

  await db.execute(sql.raw(
    `CREATE INDEX IF NOT EXISTS explorer_settings_audit_key_idx ON explorer_settings_audit (key, id DESC)`,
  ))

  // ── Track A4b: lazy provider backfill (immortal — retention NEVER lists these) ──
  //
  // Mirrors packages/db/schema.ts. Retention exemption is BY CONSTRUCTION:
  // these names appear in neither retention-policy.ts's manifests nor
  // retention-cleanup.ts's ALLOWED_TABLES, and a test pins that.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS backfill_address_txs (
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
      PRIMARY KEY (address, tx_hash)
    )
  `))
  await db.execute(sql.raw(
    `CREATE INDEX IF NOT EXISTS backfill_address_txs_addr_block_idx ON backfill_address_txs (address, block_number DESC)`,
  ))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS backfill_token_transfers (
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
    )
  `))
  await db.execute(sql.raw(
    `CREATE INDEX IF NOT EXISTS backfill_token_transfers_scope_block_idx ON backfill_token_transfers (scope_address, block_number DESC)`,
  ))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS backfill_watermarks (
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
    )
  `))
  await db.execute(sql.raw(
    `CREATE INDEX IF NOT EXISTS backfill_watermarks_claim_idx ON backfill_watermarks (status, last_attempt_at)`,
  ))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS backfill_budget (
      bucket_hour TIMESTAMPTZ PRIMARY KEY,
      pages_used  INTEGER NOT NULL DEFAULT 0
    )
  `))

  // Column migrations — idempotent ADD COLUMN IF NOT EXISTS for schema evolution.
  //
  // CRITICAL: `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` still takes an
  // AccessExclusiveLock on the table even when the column already exists.
  // Under deploy rollover, the old instance's INSERT transactions hold
  // AccessShareLock on `transactions`, and the new instance's ALTER blocks
  // behind them. On BNB under backlog that was observed to stall startup
  // for 9+ minutes before ensureSchema could continue.
  //
  // Fix: check pg_attribute first. If the column already exists, skip the
  // ALTER entirely — no lock acquired, no stall. The ALTER only runs on
  // the very first deploy that introduces a new column.
  await addColumnIfMissing('transactions', 'nonce',    'INTEGER')
  await addColumnIfMissing('transactions', 'tx_type',  'INTEGER')
  await addColumnIfMissing('tokens',       'logo_url', 'TEXT')
  // A2 (retention inversion): marks rows whose heavy `input` body was pruned in
  // place so the tx page knows to refetch it. Lock-safe: addColumnIfMissing skips
  // the ALTER entirely once the column exists (see the CRITICAL note above).
  await addColumnIfMissing('transactions', 'body_pruned', 'BOOLEAN NOT NULL DEFAULT false')
  // The sealed webhook signing key (packages/db/webhook-secret.ts). The explorer names it
  // only when it has WEBHOOK_SECRET_KEY, so without the key it does not depend on this having run.
  await addColumnIfMissing('webhooks', 'secret_enc', 'TEXT')
  // Whether a cached history row's transaction reverted. Nullable with no default, so adding it rewrites nothing:
  // the rows cached before it read NULL (unknown). The explorer reads it without depending on it existing.
  await addColumnIfMissing('backfill_address_txs', 'failed', 'BOOLEAN')
  // A verified contract's name, for GET /api's getsourcecode. Nullable with no default: rows verified
  // before it read NULL, and the explorer leaves the field out for them rather than invent one.
  await addColumnIfMissing('contracts', 'contract_name', 'TEXT')
  // Whether Sourcify's match was exact or partial. Nullable with no default: rows verified before it read NULL (unknown).
  await addColumnIfMissing('contracts', 'verify_match', 'TEXT')
  // Where gap RECORDING began — the bound on /api/health's `ok`. Left NULL here
  // ON PURPOSE, which reports `unverified` until an operator sets it.
  //
  // It is deliberately NOT stamped automatically at boot. Render's rolling
  // deploy overlaps generations (see the AccessExclusiveLock note above — the
  // outgoing instance is still writing while this runs), and the OUTGOING binary
  // skips WITHOUT recording. A baseline stamped during that window would cover
  // blocks the old generation then abandoned unrecorded, so health would report
  // a permanent, confident `ok` over real holes — a worse failure than the
  // silence being fixed, because it looks verified. There is no cooperative fix:
  // the old binary cannot be taught to record retroactively. (codex P1.)
  //
  // Set it once, deliberately, after confirming the new generation is the sole
  // writer (one instance in the Render dashboard, old deploy fully stopped):
  //
  //   UPDATE indexer_cursor
  //      SET gap_tracking_from_block = (SELECT MAX(number) FROM blocks)
  //    WHERE id = 1;
  //
  // Until then `unverified` is the honest answer, and `degraded` still fires on
  // every recorded gap — the alert works regardless of the baseline.
  await addColumnIfMissing('indexer_cursor', 'gap_tracking_from_block', 'BIGINT')

  // The block retention actually prunes below, published by the retention job.
  //
  // The completeness reader and the gap healer both need a retention floor, and
  // both MUST take it from here rather than MIN(blocks.number). When the oldest
  // retained region is itself an abandoned range, the inferred floor sits ABOVE
  // the gap: the gap reads as aged-out, health reports `ok`, and the healer goes
  // idle over damage that is inside the retention window. A floor inferred from
  // the same sparse data whose holes are being measured is circular. (codex P1.)
  //
  // NULL means no floor is known — compact pruning disabled, or retention has
  // not run since this column appeared. That counts everything and heals
  // everything: wasteful at worst, never a false all-clear.
  await addColumnIfMissing('indexer_cursor', 'compact_cutoff_block', 'BIGINT')

  // dex_trades natural key. See schema.ts — until this existed the table's only
  // key was `id serial`, so replaying a block duplicated every trade in it.
  //
  // Deliberately NULLABLE with NO DEFAULT. A sentinel default would be actively
  // harmful: Render overlaps deploy generations, and the outgoing binary does not
  // write this column, so under a default two real swaps in one transaction would
  // both take the sentinel and the new unique index would silently drop one via
  // onConflictDoNothing(). NULL makes that a no-op, and the partial unique index
  // (WHERE log_index IS NOT NULL) simply excludes rows that predate the column —
  // so no backfill runs, and none is needed.
  await addColumnIfMissing('dex_trades', 'log_index', 'INTEGER')

  // Drop any invalid indexes left behind by failed CONCURRENTLY builds.
  // See INVALID_INDEX_SWEEP_SQL for why it must stay scoped to leaf indexes.
  try {
    await sweepInvalidIndexes()
  } catch (err) {
    console.warn('[indexer] Could not check for invalid indexes:', dbErrorMessage(err))
  }

  console.log('[indexer] Schema ready.')

  // Build indexes in background using CONCURRENTLY so startup is never blocked.
  // CONCURRENTLY allows reads/writes during build — safe to run while indexing.
  // Each index is tried individually so a failure on one doesn't block the rest.
  // Drop redundant indexes — composites / unique constraints already cover these.
  // Each saves disk AND per-insert index-maintenance cost on 10M+ row tables.
  // tt_tx_idx(tx_hash) is covered by the monolithic table's unique key's leftmost
  // column (TT_NATURAL_KEY_IDX), so tx_hash lookups still use an index.
  // Dropping it cuts token_transfers index writes ~1/7 (profiled 2026-06-05:
  // token_transfers inserts were ~50% of BNB block time — the throughput ceiling).
  // token_transfers is RANGE-partitioned post-migration (see migrate-partition-tt.ts).
  // When partitioned, the migration owns its indexes (created ON ONLY parent + then
  // attached) and tt_tx_idx is the tx-lookup index that must be KEPT; CONCURRENTLY
  // index DDL also isn't allowed on a partitioned parent. So branch on it. Pre-
  // migration BNB and all of ETH keep the original monolithic behavior unchanged.
  const ttPartitioned = await isPartitioned('token_transfers')

  const dropIndexes = [
    'DROP INDEX CONCURRENTLY IF EXISTS tx_from_idx',
    'DROP INDEX CONCURRENTLY IF EXISTS tx_to_idx',
    'DROP INDEX CONCURRENTLY IF EXISTS tt_from_idx',
    'DROP INDEX CONCURRENTLY IF EXISTS tt_to_idx',
    // 0 scans on BNB after 3.3M inserts (2026-09-15), and a random-key index is
    // exactly the per-insert maintenance BNB cannot spare during retention.
    'DROP INDEX CONCURRENTLY IF EXISTS dex_pair_idx',
    // tt_tx_idx is redundant ONLY while a unique key led by tx_hash exists, i.e.
    // on the monolithic table. Post-partition there is no unique → it's the tx-lookup
    // index and must NOT be dropped.
    ...(ttPartitioned ? [] : ['DROP INDEX CONCURRENTLY IF EXISTS tt_tx_idx']),
  ]
  for (const stmt of dropIndexes) {
    try { await db.execute(sql.raw(stmt)) } catch { /* already dropped */ }
  }

  const indexes = buildConcurrentIndexList(ttPartitioned, getChainConfig().whales.nativeIndexFloorWei)

  // When partitioned, create forward partitions BEFORE the indexing loop starts
  // inserting (await, not fire-and-forget) so no insert ever hits a missing range.
  if (ttPartitioned) {
    await ensureForwardPartitions().catch(err =>
      console.warn('[indexer] ensureForwardPartitions warning:', dbErrorMessage(err)))
  }

  // Fire-and-forget: index builds run sequentially after ensureSchema() returns.
  // Sequential (not parallel) to avoid exhausting DB connection slots.
  // The main indexing loop starts immediately; indexes complete in the background.
  ;(async () => {
    for (const idx of indexes) {
      const name = idx.match(/EXISTS (\S+)/)?.[1] ?? '?'
      try {
        await db.execute(sql.raw(idx))
      } catch (err) {
        console.warn(`[indexer] Index build warning (${name}):`, dbErrorMessage(err))
      }
    }
    if (ttPartitioned) await ensurePartitionedWhaleIndex()
    try {
      for (const stmt of retireOldDexKeySql(await plainIndexIsValid(DEX_NATURAL_KEY_IDX))) {
        await db.execute(sql.raw(stmt))
        console.log(`[indexer] Retired the tx-hash dex key: ${stmt}`)
      }
    } catch (err) {
      console.warn('[indexer] Could not retire dex_tx_log_unique:', dbErrorMessage(err))
    }
    if (!ttPartitioned) {
      try {
        for (const stmt of retireOldTtKeySql(await plainIndexIsValid(TT_NATURAL_KEY_IDX))) {
          await db.transaction(async (tx) => {
            await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${TT_OLD_KEY_LOCK_TIMEOUT}'`))
            await tx.execute(sql.raw(stmt))
          })
          console.log(`[indexer] Retired the (tx_hash, log_index) transfer key: ${stmt}`)
        }
      } catch (err) {
        console.warn('[indexer] Could not retire token_transfers_tx_hash_log_index_key, next boot retries:', dbErrorMessage(err))
      }
    }
    try {
      for (const stmt of retireOldTokensHealIndexSql(await plainIndexIsValid(TOKENS_HEAL_IDX))) {
        await db.execute(sql.raw(stmt))
        console.log(`[indexer] Retired the full healer index: ${stmt}`)
      }
    } catch (err) {
      console.warn('[indexer] Could not retire tokens_holder_count_address_idx:', dbErrorMessage(err))
    }
    try {
      for (const stmt of retireOldTxWhaleIndexSql(await plainIndexIsValid('tx_whale_value_idx'))) {
        await db.execute(sql.raw(stmt))
        console.log(`[indexer] Retired the first whale index: ${stmt}`)
      }
    } catch (err) {
      console.warn('[indexer] Could not retire tx_ts_value_idx:', dbErrorMessage(err))
    }
    // Last, so it can never delay the steps above: on BNB this is one CONCURRENTLY
    // build per partition if the production build script has not already run.
    if (ttPartitioned) await ensurePartitionedTtWhaleIndex()
    if (ttPartitioned) for (const ix of TT_NFT_INDEXES) await ensurePartitionedPartialIndex(ix)
    console.log('[indexer] All indexes ready.')
  })().catch(() => { /* individual errors already logged */ })
}

/**
 * The Whale Tracker's token-side index, as data rather than a literal, because it
 * is emitted from two places that MUST agree: the flat CONCURRENTLY list (used on
 * a monolithic token_transfers) and the partitioned parent/child pair below.
 * `ALTER INDEX ... ATTACH PARTITION` accepts a child only if its definition
 * matches the parent's exactly, so a divergence between the two spellings would
 * not surface until the ATTACH ran against real partitions.
 */
/**
 * Finds invalid indexes left behind by failed CONCURRENTLY builds, so they can be
 * dropped and rebuilt — CREATE INDEX IF NOT EXISTS will not replace an invalid one.
 *
 * `c.relkind = 'i'` is load-bearing and must not be relaxed to a bare
 * `NOT i.indisvalid`. A PARTITIONED index (relkind 'I') is invalid BY DESIGN from
 * the moment it is created ON ONLY until its last partition attaches. Verified on
 * PG16 against a 3-partition token_transfers: without this filter the query
 * returns tt_token_ts_idx both immediately after the parent is created and again
 * with 2 of 3 partitions attached — so any boot landing in that window would drop
 * the parent, taking the children already attached to it. With the filter it
 * returns nothing at either point, and the parent flips valid on the last attach.
 *
 * Leaf children are still swept on purpose: dropping one leaves the parent invalid,
 * which is exactly what ensurePartitionedWhaleIndex() resumes from.
 *
 * The anti-join on pg_stat_progress_create_index is just as load-bearing: a leaf whose
 * CONCURRENTLY build is RUNNING right now is invalid too (it only turns valid at the end),
 * and a plain DROP INDEX on it queues an ACCESS EXCLUSIVE lock behind the build —
 * stalling this boot and, because the queued request blocks every later one, every
 * writer of the table until the build finishes (measured on PG16 against a held build).
 * A build that DIED has no progress row, so it is still swept.
 *
 * `n.nspname = current_schema()` is just as load-bearing: this indexer owns ONE schema,
 * but the query reads the whole cluster's catalog and the DROP below used to be an
 * UNQUALIFIED `DROP INDEX "name"`, which resolves through search_path. An invalid
 * `x_idx` in some other schema therefore dropped a perfectly VALID `x_idx` in ours.
 * The sweep now selects only our schema's indexes, and drops them schema-qualified.
 */
export const INVALID_INDEX_SWEEP_SQL = `
      SELECT n.nspname as schema_name, c.relname as index_name
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT i.indisvalid AND c.relkind = 'i'
        AND n.nspname = current_schema()
        AND NOT EXISTS (
          SELECT 1 FROM pg_stat_progress_create_index p
          WHERE p.index_relid = c.oid
            AND p.datid = (SELECT oid FROM pg_database WHERE datname = current_database())
        )
    `

/** How long the sweep's DROP waits for its lock before giving up on that index. */
export const INVALID_INDEX_DROP_LOCK_TIMEOUT = '2s'

/**
 * Drops every index INVALID_INDEX_SWEEP_SQL finds; returns the names it dropped. A DROP that
 * cannot get its lock within INVALID_INDEX_DROP_LOCK_TIMEOUT (a long reader on the table, a
 * build that started after the check) is logged and skipped — the next boot retries it —
 * rather than queueing an ACCESS EXCLUSIVE request that stalls the table behind it.
 */
export async function sweepInvalidIndexes(db: ReturnType<typeof getDb> = getDb()): Promise<string[]> {
  const dropped: string[] = []
  const invalid = await db.execute(sql.raw(INVALID_INDEX_SWEEP_SQL))
  for (const row of Array.from(invalid)) {
    const name = (row as Record<string, unknown>).index_name as string
    const schemaName = (row as Record<string, unknown>).schema_name as string
    console.log(`[indexer] Dropping invalid index: ${name}`)
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${INVALID_INDEX_DROP_LOCK_TIMEOUT}'`))
        await tx.execute(sql.raw(`DROP INDEX IF EXISTS "${schemaName.replace(/"/g, '""')}"."${name.replace(/"/g, '""')}"`))
      })
      dropped.push(name)
    } catch (err) {
      console.warn(`[indexer] Could not drop invalid index ${name} within ${INVALID_INDEX_DROP_LOCK_TIMEOUT} — skipping, next boot retries:`, dbErrorMessage(err))
    }
  }
  return dropped
}

/**
 * The dex_trades natural key moved from (tx_hash, log_index) to
 * (block_number, log_index). A log index is block-scoped, so both name the same
 * event, but the new key grows in order instead of landing every insert on a
 * random page of a large index (398 MB on BNB, probed on every insert).
 *
 * The old index may only go once the new one is VALID. Render overlaps deploy
 * generations and both write dex_trades for the same blocks, so some natural-key
 * unique index has to exist at every moment; an unfinished or failed build keeps
 * the old one in place.
 */
const DEX_NATURAL_KEY_IDX = 'dex_block_log_unique'

export function retireOldDexKeySql(replacementValid: boolean): string[] {
  return replacementValid ? ['DROP INDEX CONCURRENTLY IF EXISTS dex_tx_log_unique'] : []
}

/**
 * The token_transfers natural key moved from (tx_hash, log_index) to (tx_hash, log_index, token id): a
 * TransferBatch log yields one row per token id (transfer-log.ts merges repeated ids, so the key stays unique).
 * Only the monolithic table (ETH) has a key: its inline writer relies on it for replay safety via
 * onConflictDoNothing, and under the old key that would keep a batch's first item and drop the rest. A
 * partitioned table cannot carry a unique without the partition key; the async writer's DELETE+INSERT covers it.
 *
 * As with dex_trades, the old key goes only once the new one is VALID, since overlapping deploy generations both
 * write the tip. It is a table constraint (CREATE TABLE's UNIQUE), so it needs ALTER TABLE, taken with a short
 * lock_timeout so it never queues writes behind a long retention DELETE; the next boot retries.
 */
export const TT_NATURAL_KEY_IDX = 'tt_tx_log_item_unique'
const TT_OLD_KEY_LOCK_TIMEOUT = '5s'

export function retireOldTtKeySql(replacementValid: boolean): string[] {
  return replacementValid ? ['ALTER TABLE token_transfers DROP CONSTRAINT IF EXISTS token_transfers_tx_hash_log_index_key'] : []
}

/**
 * The token-metadata healer's keyset index, partial over its candidates.
 *
 * TOKENS_HEAL_PREDICATE is the UNION of both chains' healCandidatePredicate
 * (token-heal-query.ts): BNB's is exactly this; ETH's is `(name placeholder OR symbol
 * placeholder) AND (...)`, which implies the first two arms. Postgres only uses a
 * partial index when it can prove the query's WHERE implies the index predicate, so
 * the spelling here has to stay one the planner can prove against the healer's
 * parameterised predicates — pinned against a real Postgres by token-heal.pg.test.ts.
 * The placeholders are token-metadata.ts's UNKNOWN_NAME / UNKNOWN_SYMBOL (a test pins
 * them), written out because DDL cannot take a bound parameter.
 */
export const TOKENS_HEAL_IDX = 'tokens_heal_candidates_idx'
export const TOKENS_HEAL_PREDICATE =
  `(name IN ('Unknown','') OR symbol IN ('???','') OR (total_supply = 0 AND type = 'BEP20'))`

/**
 * The healer's first index, over every token. It goes once its partial replacement is
 * VALID: an unfinished or failed build keeps it in place, so the healer's keyset never
 * runs without one (deploy generations overlap, and the outgoing binary pages through
 * the same candidates).
 */
export function retireOldTokensHealIndexSql(replacementValid: boolean): string[] {
  return replacementValid ? ['DROP INDEX CONCURRENTLY IF EXISTS tokens_holder_count_address_idx'] : []
}

/**
 * /whales' first native index, tx_ts_value_idx ON transactions(timestamp DESC, value DESC).
 * The partial tx_whale_value_idx superseded it, and /whales always reaches that one
 * (its floor literal is spliced into every native query): 2 lifetime scans on BNB
 * against 4.8 GB maintained on every transactions insert (2026-10-14). It goes once
 * the partial is VALID, so /whales never falls back to a sequential scan.
 */
export function retireOldTxWhaleIndexSql(replacementValid: boolean): string[] {
  return replacementValid ? ['DROP INDEX CONCURRENTLY IF EXISTS tx_ts_value_idx'] : []
}

export const TT_TOKEN_TS_IDX = 'tt_token_ts_idx'
export const TT_TOKEN_TS_COLUMNS = 'token_address, timestamp DESC'

/**
 * The three statements that add TT_TOKEN_TS_IDX to one partition of a partitioned
 * `token_transfers`. Pure, so the guardrail test can assert the exact shipped SQL.
 *
 * The recipe is Postgres's online one, and the split matters:
 *   - the parent is created `ON ONLY`, which is catalog-only and leaves the index
 *     INVALID (and unused by the planner) until every partition is attached;
 *   - each child is built `CONCURRENTLY`, so no partition ever takes a write lock;
 *   - `ATTACH PARTITION` adopts the finished child.
 * The parent flips to valid on its own once the last child is attached. Building
 * the parent WITH recursion instead would lock and rebuild every partition inline,
 * which on BNB is 12 partitions of a table large enough that the whale query was
 * timing out on it.
 */
export function buildPartitionedWhaleIndexSql(partition: string): {
  parent: string
  child: string
  childName: string
  attach: string
} {
  // Derived from the partition name so it is unique per partition and identical
  // across boots — `IF NOT EXISTS` is only idempotent if the name is stable.
  // Partitions are `token_transfers_p_<lo>` (plus `token_transfers_legacy` from
  // the migration), so dropping the shared table prefix keeps names well inside
  // Postgres's 63-byte identifier limit, where a truncated collision would
  // silently attach the wrong child.
  const suffix = partition.startsWith('token_transfers_')
    ? partition.slice('token_transfers_'.length)
    : partition
  const childName = `tt_token_ts_${suffix}`
  return {
    parent: `CREATE INDEX IF NOT EXISTS ${TT_TOKEN_TS_IDX} ON ONLY token_transfers(${TT_TOKEN_TS_COLUMNS})`,
    child: `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${childName} ON ${partition}(${TT_TOKEN_TS_COLUMNS})`,
    childName,
    attach: `ALTER INDEX ${TT_TOKEN_TS_IDX} ATTACH PARTITION ${childName}`,
  }
}

export const TT_WHALE_IDX = 'tt_whale_idx'
export const TT_WHALE_COLUMNS = 'token_address, value DESC'

/** The combined whale-size partial index on `token_transfers`. */
type TtWhaleIndex = {
  /** The name on the monolithic table or the partitioned parent. */
  name: string
  /** `(token_address = '<a1>' AND value > <F1>) OR (…)`: every literal, one arm per tracked token. */
  predicate: string
}

/**
 * The partial index behind "largest transfers of token X": ONE per chain,
 * `(token_address, value DESC) WHERE (token_address = '<a1>' AND value > <F1>) OR (…)`, an
 * arm per tracked token (config order: wrapped native first, then the stablecoins) with
 * that token's chain-config `indexFloor`. The floor is 100x the display threshold, so the
 * index holds only whale-size rows and the write overhead is limited to them — a full
 * `(token_address, value)` index would add a b-tree insert to EVERY transfer, the very
 * cost BNB's throughput cannot spare. One index rather than one per token: the build reads
 * each partition once instead of once per token (BNB: 5 builds, not 15).
 *
 * A query `WHERE token_address = '<a2>' AND value > <F2> ORDER BY value DESC LIMIT n` uses
 * it: Postgres proves that conjunction implies the second arm, and the equality on the
 * leading column makes the `value DESC` order come from the index (Merge Append across
 * partitions). Proven by EXPLAIN in tt-whale-index.pg.test.ts for every arm, on both shapes.
 *
 * THE NAME ENCODES THE PREDICATE. `CREATE INDEX IF NOT EXISTS` keeps whatever index already
 * has the name, so adding a token or changing a floor and keeping `tt_whale_idx` would
 * silently leave production on the OLD predicate (queries for the new token would never use
 * it). Any change to the token set or a floor therefore needs a new name — `tt_whale_v2_idx`
 * — and the exact-predicate pins in ensure-schema.test.ts fail on such a change to say so.
 *
 * Pure, and the single source of the statements: the flat CONCURRENTLY list (ETH, a
 * monolithic table) and the partitioned builder (BNB) both render from here. (The one-off
 * production build script embeds the same text, hand-copied; building both ways and
 * diffing pg_get_indexdef showed them identical.)
 *
 * Postgres only uses a partial index when it can PROVE the query implies the predicate,
 * so the addresses and floors are literals in the DDL and must be literals in the query
 * too (partial-index-needs-literal-predicate).
 *
 * Spliced into DDL, so each piece is proven here rather than trusting config. An address
 * must be lowercase: `token_transfers.token_address` is stored lowercase, and a mixed-case
 * literal would build an arm that is valid, empty, and never matches.
 */
export function ttWhaleIndex(
  whales: Pick<WhaleConfig, 'wrapped' | 'stablecoins'> = getChainConfig().whales,
): TtWhaleIndex {
  const tokens = [whales.wrapped, ...whales.stablecoins]
  const arms = tokens.map((t) => {
    if (!/^0x[0-9a-f]{40}$/.test(t.address)) {
      throw new Error(`ttWhaleIndex: token address must be 0x + 40 lowercase hex, got ${JSON.stringify(t.address)}`)
    }
    if (!/^[0-9]+$/.test(t.indexFloor)) {
      throw new Error(`ttWhaleIndex: ${t.symbol} indexFloor must be digits, got ${JSON.stringify(t.indexFloor)}`)
    }
    return `(token_address = '${t.address}' AND value > ${t.indexFloor})`
  })
  if (new Set(tokens.map(t => t.address)).size !== tokens.length) {
    throw new Error(`ttWhaleIndex: duplicate token address in ${tokens.map(t => t.symbol).join(', ')}`)
  }
  return { name: TT_WHALE_IDX, predicate: arms.join(' OR ') }
}

/** A partial index on `token_transfers`, built per partition on BNB (ensurePartitionedPartialIndex). */
type PartitionedPartialIndex = {
  /** The name on the monolithic table or the partitioned parent. */
  name: string
  columns: string
  /** Literal SQL: Postgres uses a partial index only when it can prove the query implies it. */
  predicate: string
  /** Each partition's child is `<partition>_<childSuffix>`. */
  childSuffix: string
}

/**
 * The statements that add a partial index to one partition of a partitioned
 * `token_transfers`: the same recipe as buildPartitionedWhaleIndexSql (parent ON ONLY,
 * child CONCURRENTLY, ATTACH), with the child name `<partition>_<childSuffix>`.
 * `ATTACH PARTITION` adopts a child only if its definition matches the parent's, so the
 * columns and predicate come from the one spec for both.
 */
export function buildPartitionedPartialIndexSql(ix: PartitionedPartialIndex, partition: string): {
  parent: string
  child: string
  childName: string
  attach: string
} {
  const childName = `${partition}_${ix.childSuffix}`
  return {
    parent: `CREATE INDEX IF NOT EXISTS ${ix.name} ON ONLY token_transfers(${ix.columns}) WHERE ${ix.predicate}`,
    child: `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${childName} ON ${partition}(${ix.columns}) WHERE ${ix.predicate}`,
    childName,
    attach: `ALTER INDEX ${ix.name} ATTACH PARTITION ${childName}`,
  }
}

/** The whale index as a PartitionedPartialIndex: child `<partition>_whale_idx`. */
function ttWhalePartial(w: TtWhaleIndex): PartitionedPartialIndex {
  return { name: w.name, columns: TT_WHALE_COLUMNS, predicate: w.predicate, childSuffix: 'whale_idx' }
}

export function buildPartitionedTtWhaleIndexSql(w: TtWhaleIndex, partition: string) {
  return buildPartitionedPartialIndexSql(ttWhalePartial(w), partition)
}

/**
 * The address page's NFTs tab: one walk per side of an address's NFT transfers, newest
 * first. `token_id` is set only for BEP-721/1155 transfers (block-processor.ts, the only
 * writer of token_transfers), so the indexes hold the NFT rows alone and a wallet with
 * millions of fungible transfers and no NFTs costs one empty index probe. `block_number`,
 * not `timestamp`, because the tab orders by it. The tab's query must repeat the
 * `token_id IS NOT NULL` literally for the planner to use them.
 */
export const TT_NFT_INDEXES: readonly PartitionedPartialIndex[] = [
  { name: 'tt_nft_to_blk_idx', columns: 'to_address, block_number DESC', predicate: 'token_id IS NOT NULL', childSuffix: 'nft_to_blk_idx' },
  { name: 'tt_nft_from_blk_idx', columns: 'from_address, block_number DESC', predicate: 'token_id IS NOT NULL', childSuffix: 'nft_from_blk_idx' },
]

/**
 * Full background-build index list. Pure (no DB) so the guardrail test can
 * assert against the exact shipped statements. token_transfers index DDL is
 * skipped when partitioned — the partition migration owns those indexes, and
 * CONCURRENTLY isn't valid on a partitioned parent.
 */
export function buildConcurrentIndexList(
  ttPartitioned: boolean,
  nativeWhaleFloorWei: string,
  ttWhale: TtWhaleIndex = ttWhaleIndex(),
): string[] {
  // Spliced into DDL, so prove it is a bare integer rather than trusting config.
  if (!/^[0-9]+$/.test(nativeWhaleFloorWei)) {
    throw new Error(
      `buildConcurrentIndexList: native whale floor must be digits, got ${JSON.stringify(nativeWhaleFloorWei)}`,
    )
  }

  const ttIndexes = ttPartitioned ? [] : [
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tt_token_idx            ON token_transfers(token_address)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tt_from_ts_idx          ON token_transfers(from_address, timestamp DESC)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tt_to_ts_idx            ON token_transfers(to_address, timestamp DESC)',
    // Whale Tracker token half. Reachable only on the monolithic table —
    // ensurePartitionedWhaleIndex() builds the identical index on BNB, where
    // CONCURRENTLY is rejected on a partitioned parent.
    `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${TT_TOKEN_TS_IDX}        ON token_transfers(${TT_TOKEN_TS_COLUMNS})`,
    // The combined whale-size partial index (see ttWhaleIndex). Monolithic only;
    // ensurePartitionedTtWhaleIndex() builds the identical one on BNB.
    `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${ttWhale.name} ON token_transfers(${TT_WHALE_COLUMNS}) WHERE ${ttWhale.predicate}`,
    // The NFTs tab's indexes (TT_NFT_INDEXES). Monolithic only; ensurePartitionedPartialIndex()
    // builds the identical ones on BNB.
    ...TT_NFT_INDEXES.map(ix => `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${ix.name} ON token_transfers(${ix.columns}) WHERE ${ix.predicate}`),
    // Replay safety for the inline writer — see TT_NATURAL_KEY_IDX.
    `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ${TT_NATURAL_KEY_IDX} ON token_transfers(tx_hash, log_index, COALESCE(token_id, -1))`,
    // tt_tx_idx(tx_hash) intentionally NOT created here — on the monolithic table it's
    // covered by the unique key's leftmost column (tx_hash).
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tt_block_idx            ON token_transfers(block_number)',
  ]

  return [
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS blocks_miner_idx        ON blocks(miner)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS blocks_timestamp_idx    ON blocks(timestamp)',
    // Composite indexes: cover both point lookups and address+time range queries
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tx_from_ts_idx          ON transactions(from_address, timestamp DESC)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tx_to_ts_idx            ON transactions(to_address, timestamp DESC)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tx_block_idx            ON transactions(block_number)',
    // A2 body-prune batch scans: retention batches on `block_number < cutoff AND
    // body_pruned = false`. Via the plain tx_block_idx that walk re-visits the
    // ever-growing pruned prefix on every batch — O(prefix × batches) once
    // COMPACT_RETENTION_DAYS > RETENTION_DAYS lets pruned rows persist (root
    // cause of BNB's 1h+ first inversion cycle). This partial index holds only
    // unpruned rows, so each batch walk is bounded by real work and the index
    // shrinks as rows prune. The WHERE spelling must stay exactly
    // `body_pruned = false` — the same fragment pruneTransactionBodies filters
    // on — so the planner can prove the query implies the index predicate.
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tx_body_unpruned_idx    ON transactions(block_number) WHERE body_pruned = false',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tx_timestamp_idx        ON transactions(timestamp)',
    // Whale Tracker native half: `timestamp >= cutoff AND value > threshold
    // ORDER BY value DESC LIMIT 25`. Without an index carrying `value`, the
    // planner seq-scans all of `transactions` — measured 37.5s on ETH and past a
    // 60s statement timeout on BNB, against the page's own 15s budget, which is
    // what left /whales serving its error state.
    //
    // The first fix, tx_ts_value_idx ON transactions(timestamp DESC, value DESC),
    // dropped the heap SCAN but not the heap FETCHES (now retired at boot, see
    // retireOldTxWhaleIndexSql). It still read every candidate row from the heap to sort it, then
    // threw all but 25 away: 47,692 rows / 23.8s on ETH at 24h, and on BNB
    // 24.8-58.5s at every threshold we can safely set. Raising the threshold
    // does not fix that — under retention-prune I/O the per-row cost swings
    // 3.5-9.4ms, so the total is set by contention, not by the row count.
    //
    // Leading on `value` instead makes the index supply the ORDER BY, so the
    // scan stops at 25 rows and `timestamp` is checked in-index (Index Cond,
    // not Filter — no heap access for rows that fail it). Partial, so it holds
    // only the ~190k rows per chain the page could ever return: 1.2 MB per
    // 29.5k rows measured, ~7.5 MB at prod scale.
    //
    // Verified on PG16 against a fixture built to measured prod selectivity
    // (1.47% of rows above the floor; 24h = 42% of those; 1h = 2%):
    //   tx_ts_value_idx     13,340 rows  14,719 buffers  80.8 ms
    //   tx_whale_value_idx      25 rows      27 buffers   0.16 ms
    //
    // The predicate MUST stay character-identical to
    // `chainConfig.whales.nativeIndexFloorWei`, which the explorer splices into
    // the query as a literal. Postgres only uses a partial index when it can
    // prove the query implies the predicate, and a parameter cannot prove it.
    `CREATE INDEX CONCURRENTLY IF NOT EXISTS tx_whale_value_idx      ON transactions(value DESC, timestamp DESC) WHERE value > ${nativeWhaleFloorWei}`,
    ...ttIndexes,
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS logs_address_topic0_idx ON logs(address, topic0)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS logs_tx_idx             ON logs(tx_hash)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS dex_maker_idx           ON dex_trades(maker)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS dex_block_idx           ON dex_trades(block_number)',
    // Replay safety: what finally lets onConflictDoNothing() dedupe a dex_trade,
    // keyed on (block_number, log_index) — see DEX_NATURAL_KEY_IDX.
    // PARTIAL over rows that carry the key, so rows predating log_index are
    // excluded rather than depended on to be distinct — the build cannot fail on
    // legacy data, so no migration has to run first and there is no state where a
    // failed build wedges the next boot.
    `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ${DEX_NATURAL_KEY_IDX} ON dex_trades(block_number, log_index) WHERE log_index IS NOT NULL`,
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tb_holder_idx           ON token_balances(holder_address)',
    // Top-N tokens by holders (explorer sitemap top-5000, token directory)
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tokens_holder_count_idx ON tokens(holder_count DESC)',
    // Token search by symbol / name: `lower(symbol) = $1` (exact) and
    // `lower(symbol) LIKE $1 || '%'` (prefix) had no index, so both seq-scanned the
    // whole table (4.66M rows on BNB, 460k on ETH). text_pattern_ops is what lets the
    // prefix form use a b-tree under a non-C collation; the same opclass serves
    // equality, so one index per column covers both. ~200 MB on BNB, ~20 MB on ETH.
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tokens_lower_symbol_idx ON tokens(lower(symbol) text_pattern_ops)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS tokens_lower_name_idx   ON tokens(lower(name) text_pattern_ops)',
    // The token-metadata healer pages through its candidates by keyset, resuming at
    // a (holder_count, address) cursor. That is an Index Cond only as a row
    // comparison, and a row comparison needs every column in ONE direction — so
    // address is DESC to match holder_count, and the healer's ORDER BY says the same
    // (token-heal-query.ts; pinned by token-heal-query.test.ts).
    //
    // PARTIAL, over the union of both chains' candidate predicates (see
    // TOKENS_HEAL_PREDICATE). The first spelling indexed every token: a deep page still
    // heap-fetched and filtered every non-candidate in its way (measured 2026-10-06:
    // 3,327 rows / 2.76 s per page on BNB, 17,904 / 2.58 s on ETH, candidates being ~2%
    // and ~0.4% of the 0-holder region), and the index was 296 MB on BNB. Over the
    // candidates alone a BNB page reads no non-candidate at all.
    `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${TOKENS_HEAL_IDX} ON tokens(holder_count DESC, address DESC) WHERE ${TOKENS_HEAL_PREDICATE}`,
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS webhooks_owner_idx      ON webhooks(owner_address)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS api_keys_owner_idx      ON api_keys(owner_address)',
  ]
}

/**
 * Run `ALTER TABLE ... ADD COLUMN` only if the column is actually missing.
 *
 * `ADD COLUMN IF NOT EXISTS` still takes an AccessExclusiveLock when the column
 * already exists — which stalls the new deploy behind the old instance's
 * ongoing INSERT transactions. Checking pg_attribute first is a cheap read
 * that takes no write lock, so the no-op path is truly free.
 */
async function addColumnIfMissing(table: string, column: string, type: string): Promise<void> {
  const db = getDb()
  const result = await db.execute(sql`
    SELECT 1 FROM pg_attribute
    WHERE attrelid = ${table}::regclass
      AND attname  = ${column}
      AND NOT attisdropped
    LIMIT 1
  `)
  const rows = Array.from(result)
  if (rows.length > 0) return
  await db.execute(sql.raw(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${type}`))
}

/**
 * Make `column` nullable with no default, only if it is still NOT NULL.
 *
 * Same trap as addColumnIfMissing: `ALTER TABLE` takes an AccessExclusiveLock even
 * when it changes nothing, so the no-op path must be decided by a catalog read.
 * Dropping the default goes with dropping NOT NULL — a default would put a real-
 * looking value back wherever a writer omits the column.
 */
async function dropNotNullIfSet(table: string, column: string): Promise<void> {
  const db = getDb()
  const result = await db.execute(sql`
    SELECT 1 FROM pg_attribute
    WHERE attrelid = ${table}::regclass
      AND attname  = ${column}
      AND NOT attisdropped
      AND attnotnull
    LIMIT 1
  `)
  if (Array.from(result).length === 0) return
  await db.execute(sql.raw(`ALTER TABLE ${table} ALTER COLUMN ${column} DROP NOT NULL, ALTER COLUMN ${column} DROP DEFAULT`))
}

/**
 * True if `table` is a declaratively-partitioned (RANGE/LIST/HASH) table.
 *
 * The catalog helpers below resolve their NAME with to_regclass() — the same search_path
 * resolution every unqualified statement in this file uses — and never by bare relname.
 * A relname match is cluster-wide, so a same-named relation in another schema answered
 * for ours (and a DROP then acted on whichever one search_path found).
 */
export async function isPartitioned(table: string, db: ReturnType<typeof getDb> = getDb()): Promise<boolean> {
  const res = await db.execute(sql`
    SELECT 1 FROM pg_partitioned_table p
    WHERE p.partrelid = to_regclass(${table})
    LIMIT 1
  `)
  return Array.from(res).length > 0
}

/** Tables that are RANGE-partitioned by block_number and pruned by DROP PARTITION. */
export type PartitionedParent = 'token_transfers' | 'internal_transactions'

/** True if a relation of that name (table or index) resolves via search_path. */
async function relationExists(name: string): Promise<boolean> {
  const res = await getDb().execute(sql`SELECT to_regclass(${name}) IS NOT NULL AS present`)
  return (Array.from(res)[0] as { present?: boolean } | undefined)?.present === true
}

/**
 * List token_transfers RANGE partitions as { name, lo, hi } (block_number bounds),
 * sorted ascending. Skips a DEFAULT partition (no FROM..TO). Used by both forward-
 * partition creation and DROP-PARTITION retention.
 */
export async function listTokenTransferPartitions(
  db: ReturnType<typeof getDb> = getDb(),
): Promise<Array<{ name: string; schema: string; lo: number; hi: number }>> {
  return listPartitions('token_transfers', db)
}

/** The same listing for any partitioned parent. Missing parent → []. */
export async function listPartitions(
  parent: PartitionedParent,
  db: ReturnType<typeof getDb> = getDb(),
): Promise<Array<{ name: string; schema: string; lo: number; hi: number }>> {
  // Return each child's schema (nspname) alongside its name: retention discovers
  // partitions by OID here but DROPs/DELETEs them by name, so it must qualify with
  // the schema from THIS row or search_path could redirect the op (retention O2 P1).
  const res = await db.execute(sql`
    SELECT c.relname AS name, n.nspname AS schema, pg_get_expr(c.relpartbound, c.oid) AS bound
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE i.inhparent = to_regclass(${parent})
  `)
  const out: Array<{ name: string; schema: string; lo: number; hi: number }> = []
  for (const row of Array.from(res) as Array<Record<string, unknown>>) {
    const bound = String(row.bound ?? '')
    // e.g. "FOR VALUES FROM ('0') TO ('192000')" or "... FROM (0) TO (192000)"
    const m = bound.match(/FROM \('?(\d+)'?\) TO \('?(\d+)'?\)/)
    if (!m) continue
    out.push({ name: String(row.name), schema: String(row.schema), lo: Number(m[1]), hi: Number(m[2]) })
  }
  return out.sort((a, b) => a.lo - b.lo)
}

/** True if an ordinary (non-partitioned) index exists and is valid. */
async function plainIndexIsValid(name: string): Promise<boolean> {
  const db = getDb()
  const res = await db.execute(sql`
    SELECT i.indisvalid FROM pg_class c
    JOIN pg_index i ON i.indexrelid = c.oid
    WHERE c.oid = to_regclass(${name}) AND c.relkind = 'i'
    LIMIT 1
  `)
  const row = Array.from(res)[0] as Record<string, unknown> | undefined
  return row?.indisvalid === true
}

/** True if a PARTITIONED index exists and every partition is attached. */
async function partitionedIndexIsValid(name: string): Promise<boolean> {
  const db = getDb()
  const res = await db.execute(sql`
    SELECT i.indisvalid FROM pg_class c
    JOIN pg_index i ON i.indexrelid = c.oid
    WHERE c.oid = to_regclass(${name}) AND c.relkind = 'I'
    LIMIT 1
  `)
  const row = Array.from(res)[0] as Record<string, unknown> | undefined
  return row?.indisvalid === true
}

/** Child index names already attached to a partitioned index. */
async function listAttachedChildIndexes(parent: string): Promise<Set<string>> {
  const db = getDb()
  const res = await db.execute(sql`
    SELECT c.relname AS name
    FROM pg_inherits inh
    JOIN pg_class c ON c.oid = inh.inhrelid
    JOIN pg_class pc ON pc.oid = inh.inhparent
    WHERE pc.oid = to_regclass(${parent}) AND pc.relkind = 'I'
  `)
  return new Set(Array.from(res).map(r => String((r as Record<string, unknown>).name)))
}

/**
 * Build TT_TOKEN_TS_IDX across a partitioned `token_transfers` (BNB). No-op on a
 * monolithic table, where buildConcurrentIndexList() emits the same index inline.
 *
 * Once the parent index is valid, `CREATE TABLE ... PARTITION OF` gives every
 * future partition a matching child for free — so ensureForwardPartitions() keeps
 * new block ranges covered with no periodic pass here, and the newest partition
 * (the one the 1h/24h whale queries actually read) can never be silently missing
 * the index.
 *
 * Runs in the background after boot: the child builds are CONCURRENTLY over the
 * whole table and are slow, but they never take a write lock.
 */
async function ensurePartitionedWhaleIndex(): Promise<void> {
  const db = getDb()
  if (!(await isPartitioned('token_transfers'))) return

  // Steady state must cost nothing. A valid parent means every partition is
  // already attached; returning here also keeps CREATE INDEX ON ONLY from
  // reaching for a lock on the parent behind the outgoing deploy generation's
  // in-flight inserts, the same no-op-still-locks trap addColumnIfMissing avoids.
  if (await partitionedIndexIsValid(TT_TOKEN_TS_IDX)) return

  const parts = await listTokenTransferPartitions()
  if (parts.length === 0) return  // migration not run yet — nothing to index

  try {
    await db.execute(sql.raw(buildPartitionedWhaleIndexSql(parts[0].name).parent))
  } catch (err) {
    console.warn(`[indexer] ${TT_TOKEN_TS_IDX} parent create failed:`,
      dbErrorMessage(err))
    return
  }

  const attached = await listAttachedChildIndexes(TT_TOKEN_TS_IDX)
  let done = 0
  for (const part of parts) {
    const { child, attach, childName } = buildPartitionedWhaleIndexSql(part.name)
    try {
      await db.execute(sql.raw(child))
      if (!attached.has(childName)) await db.execute(sql.raw(attach))
      done++
    } catch (err) {
      // Logged, never swallowed: a partition that fails here leaves the parent
      // invalid, and the next boot resumes from exactly this point.
      console.warn(`[indexer] ${TT_TOKEN_TS_IDX} on ${part.name} failed:`,
        dbErrorMessage(err))
    }
  }

  // Report the state Postgres actually reached, not the fact that the loop ended.
  // The parent only turns valid when the LAST partition attaches, so a partial
  // run must not read as a completed one.
  const valid = await partitionedIndexIsValid(TT_TOKEN_TS_IDX)
  console.log(`[indexer] ${TT_TOKEN_TS_IDX}: ${done}/${parts.length} partitions indexed, parent valid=${valid}`)
}

/** partition table name -> its child index name, for every partition that already carries a child attached to the partitioned index `parent`. */
async function listPartitionsWithAttachedIndex(parent: string): Promise<Map<string, string>> {
  const res = await getDb().execute(sql`
    SELECT t.relname AS name, ci.relname AS child
    FROM pg_inherits inh
    JOIN pg_class pc ON pc.oid = inh.inhparent
    JOIN pg_class ci ON ci.oid = inh.inhrelid
    JOIN pg_index i ON i.indexrelid = ci.oid
    JOIN pg_class t ON t.oid = i.indrelid
    WHERE pc.oid = to_regclass(${parent}) AND pc.relkind = 'I'
  `)
  return new Map(Array.from(res).map(r => [String((r as Record<string, unknown>).name), String((r as Record<string, unknown>).child)]))
}

/**
 * Build the whale index (ttWhaleIndex) across a partitioned `token_transfers` (BNB).
 * No-op on a monolithic table, where buildConcurrentIndexList() emits it inline. Same
 * recipe and same guarantees as ensurePartitionedWhaleIndex: a valid parent returns before
 * any DDL (steady state costs one catalog read and takes no lock), a partial run resumes
 * where it stopped, and once the parent is valid `CREATE TABLE … PARTITION OF` gives every
 * new partition its child.
 *
 * Differs from it in two ways, on purpose:
 *  - it asks Postgres which partitions already have an attached child instead of going by
 *    child NAME. A partition created while the parent is still invalid is cloned an index
 *    under Postgres's own name (`<partition>_token_address_value_idx`) — verified on PG16 —
 *    and going by name would build a second, unattachable duplicate beside it;
 *  - it re-validates a parent that is invalid only because retention DROPPED the last
 *    uncovered partition mid-build. Postgres re-evaluates validity on ATTACH alone, so the
 *    parent would otherwise stay invalid for ever with every partition indexed; a repeated
 *    ATTACH of an already-attached child counts on PG 16.14, 18.4 and 18.6 (measured) but
 *    NOT on 18.1 and 18.3, where the parent stays invalid. That is harmless — the planner
 *    uses the leaf indexes, never the parent's flag — and costs one repeated no-op ATTACH
 *    per boot. (Production: BNB, the only partitioned chain, is 18.4.)
 *
 * Never throws: it runs last in the background pass and an index that failed here is
 * retried by the next boot, so it must not take later steps down with it.
 */
export async function ensurePartitionedTtWhaleIndex(
  w: TtWhaleIndex = ttWhaleIndex(),
): Promise<void> {
  return ensurePartitionedPartialIndex(ttWhalePartial(w))
}

async function indexIsValid(name: string): Promise<boolean> {
  const [row] = Array.from(await getDb().execute(sql`
    SELECT i.indisvalid FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.oid = to_regclass(${name})
  `)) as Array<{ indisvalid: boolean }>
  return row?.indisvalid === true
}

/** The same build for any PartitionedPartialIndex (the whale index, the NFTs tab's). Never throws. */
export async function ensurePartitionedPartialIndex(ix: PartitionedPartialIndex): Promise<void> {
  try {
    if (!(await isPartitioned('token_transfers'))) return
    const db = getDb()
    if (await partitionedIndexIsValid(ix.name)) return

    const parts = await listTokenTransferPartitions()
    if (parts.length === 0) return  // migration not run yet — nothing to index

    try {
      await db.execute(sql.raw(buildPartitionedPartialIndexSql(ix, parts[0].name).parent))
    } catch (err) {
      console.warn(`[indexer] ${ix.name} parent create failed:`, dbErrorMessage(err))
      return
    }

    const covered = await listPartitionsWithAttachedIndex(ix.name)
    let done = 0
    for (const part of parts) {
      const attachedChild = covered.get(part.name)
      if (attachedChild) {
        if (await indexIsValid(attachedChild)) { done++; continue }
        // Attached but INVALID: a CONCURRENTLY build was interrupted (overlapping deploy generations deadlock), and a
        // later boot found the half-built index ("already exists, skipping") and attached it. The boot sweep cannot
        // drop an attached child (the parent requires it), and counting it as covered left that partition without the
        // index for good: BNB token_transfers_p_132090552, 2026-11-09. REINDEX CONCURRENTLY rebuilds it in place and
        // keeps it attached (measured on PG 16.13).
        try {
          await db.execute(sql.raw(`REINDEX INDEX CONCURRENTLY ${attachedChild}`))
          done++
        } catch (err) {
          console.warn(`[indexer] ${ix.name}: rebuilding invalid ${attachedChild} failed:`, dbErrorMessage(err))
        }
        continue
      }
      const { child, attach } = buildPartitionedPartialIndexSql(ix, part.name)
      try {
        await db.execute(sql.raw(child))
        await db.execute(sql.raw(attach))
        done++
      } catch (err) {
        // Logged, never swallowed: a failed partition leaves the parent invalid and
        // the next boot resumes from exactly here.
        console.warn(`[indexer] ${ix.name} on ${part.name} failed:`, dbErrorMessage(err))
      }
    }

    let valid = await partitionedIndexIsValid(ix.name)
    if (!valid) {
      const now = await listTokenTransferPartitions()
      const attachedNow = await listPartitionsWithAttachedIndex(ix.name)
      const anyChild = attachedNow.values().next().value as string | undefined
      if (anyChild && now.length > 0 && now.every(p => attachedNow.has(p.name))) {
        try {
          await db.execute(sql.raw(`ALTER INDEX ${ix.name} ATTACH PARTITION ${anyChild}`))
          valid = await partitionedIndexIsValid(ix.name)
        } catch (err) {
          console.warn(`[indexer] ${ix.name} re-validate failed:`, dbErrorMessage(err))
        }
      }
    }
    console.log(`[indexer] ${ix.name}: ${done}/${parts.length} partitions indexed, parent valid=${valid}`)
  } catch (err) {
    console.warn(`[indexer] ${ix.name} failed:`, dbErrorMessage(err))
  }
}

/** How long ensureForwardPartitions waits for token_transfers' lock before leaving the partition to its next run. */
const FORWARD_PARTITION_LOCK_TIMEOUT = '2s'

/** Pure. The exclusive upper end of the unbroken run of partitions from `from`; `from` itself means it is not covered. */
export function coveredUpTo(parts: readonly { lo: number; hi: number }[], from: number): number {
  let bound = from
  for (;;) {
    const hit = parts.find(p => p.lo <= bound && bound < p.hi)
    if (!hit) return bound
    bound = hit.hi
  }
}

/**
 * Ensure token_transfers has empty partitions covering well past where data
 * continues, so the writer never hits a missing range: PARTITION_AHEAD widths past
 * the highest of MAX(token_transfers.block_number), MAX(blocks.number) and `anchor`
 * (the block a MAX_LAG skip is about to land on). Extends contiguously from the
 * highest existing upper bound in PARTITION_BLOCKS-wide chunks. When retention has
 * dropped every partition, the ladder is re-seeded at that position, never at
 * genesis; with nothing to anchor on, nothing is made. Safe to call at boot and on
 * the retention interval.
 *
 * Returns the covered bound READ BACK from the catalog after the DDL: coveredUpTo
 * from `anchor`, or from the position when no anchor is given. A lock timeout stops
 * the ladder early, and `CREATE TABLE IF NOT EXISTS` silently skips a name that is
 * already taken, so the DDL succeeding proves nothing. Null when token_transfers is
 * not partitioned, where any block can be written.
 *
 * `lockTimeout: null` waits for the lock instead of giving up: the partitioning
 * migration's call, which has no partition ahead to fall back on.
 */
export async function ensureForwardPartitions(
  { lockTimeout = FORWARD_PARTITION_LOCK_TIMEOUT, anchor = 0, db = getDb() }:
    { lockTimeout?: string | null; anchor?: number; db?: ReturnType<typeof getDb> } = {},
): Promise<number | null> {
  if (!(await isPartitioned('token_transfers', db))) return null
  const { blocks: width, ahead } = indexerConfig.partitions   // ~1 day BSC

  const maxOf = async (q: ReturnType<typeof sql>) => Number((Array.from(await db.execute(q))[0] as Record<string, unknown>).m) || 0
  const position = Math.max(
    await maxOf(sql`SELECT COALESCE(MAX(block_number), 0)::bigint AS m FROM token_transfers`),
    await maxOf(sql`SELECT COALESCE(MAX(number), 0)::bigint AS m FROM blocks`),
    anchor,
  )
  const from = anchor || position
  const parts = await listTokenTransferPartitions(db)
  if (parts.length === 0 && position === 0) return coveredUpTo([], from)

  // Contiguous from the highest bound; with no partitions at all, width-aligned at the position.
  const start = parts.length > 0 ? Math.max(...parts.map(p => p.hi)) : position
  const ranges = partitionRangesToCreate(parts, width, start, position + ahead * width)

  let created = 0
  let upper = start
  for (const { lo, hi } of ranges) {
    const name = `token_transfers_p_${lo}`
    try {
      // CREATE TABLE … PARTITION OF takes ACCESS EXCLUSIVE on token_transfers, and while it waits for that lock
      // every later reader and writer queues behind it: on BNB at 16:12Z on 2026-10-21 it waited out the 15 s
      // statement timeout three times, and 17 tx-page reads timed out in its queue. Partitions are made
      // PARTITION_AHEAD widths early, so giving up after a moment loses nothing: the next run (boot, or
      // retention every 6 h) makes it.
      await db.transaction(async (tx) => {
        if (lockTimeout) await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${lockTimeout}'`))
        await tx.execute(sql.raw(
          `CREATE TABLE IF NOT EXISTS ${name} PARTITION OF token_transfers FOR VALUES FROM (${lo}) TO (${hi})`,
        ))
      })
      created++
    } catch (err) {
      console.warn(`[indexer] forward partition ${name} warning:`, dbErrorMessage(err))
      break
    }
    upper = hi
  }
  if (created > 0) console.log(`[indexer] ensured ${created} forward token_transfers partition(s) up to block ${upper}`)
  return coveredUpTo(await listTokenTransferPartitions(db), from)
}

let skipPartitionDdlAt = 0

/**
 * Before a MAX_LAG skip: null when token_transfers can take every block in
 * [from, through], otherwise why not, starting "ALERT". A skip past the last bound
 * otherwise stalls the writer on "no partition of relation … found for row".
 *
 * Partitions are made only when coverage is short, and at most once a minute: each
 * attempt queues readers and writers behind its lock for up to the lock timeout, and
 * a refused skip asks again on the next loop pass. Never throws.
 */
export async function skipPartitionRefusal(
  from: number,
  through: number,
  db: ReturnType<typeof getDb> = getDb(),
): Promise<string | null> {
  try {
    if (!(await isPartitioned('token_transfers', db))) return null
    if (coveredUpTo(await listTokenTransferPartitions(db), from) > through) return null
    if (Date.now() - skipPartitionDdlAt < 60_000) return `ALERT token_transfers partitions do not cover ${from}..${through} yet`
    skipPartitionDdlAt = Date.now()
    const covered = await ensureForwardPartitions({ anchor: from, db })
    return covered === null || covered > through
      ? null
      : `ALERT no token_transfers partition for block ${covered} (the skip needs ${from}..${through})`
  } catch (err) {
    return `ALERT token_transfers partition check failed: ${dbErrorMessage(err)}`
  }
}

/**
 * Pure. The `[lo, hi)` ranges to CREATE so that partitions cover every block in
 * `[fromBlock, toBlock]`, given what already exists. Width-aligned when starting
 * fresh — and starting fresh means starting at `fromBlock`, never at 0: a ladder
 * seeded from genesis would be tens of thousands of empty tables. An existing
 * partition is never straddled, whatever its alignment; the ladder resumes at its
 * upper bound.
 */
export function partitionRangesToCreate(
  existing: readonly { lo: number; hi: number }[],
  width: number,
  fromBlock: number,
  toBlock: number,
): Array<{ lo: number; hi: number }> {
  const covering = (block: number) => existing.find(p => p.lo <= block && block < p.hi)
  const out: Array<{ lo: number; hi: number }> = []
  let cursor = Math.floor(fromBlock / width) * width
  // Bounded so a bad width can never spin forever.
  for (let guard = 0; cursor <= toBlock && guard < 10_000; guard++) {
    const hit = covering(cursor)
    if (hit) { cursor = hit.hi; continue }
    // Stop short of the next existing partition rather than overlap it.
    const next = existing.filter(p => p.lo > cursor).reduce<number | null>((m, p) => m === null || p.lo < m ? p.lo : m, null)
    const hi = next !== null && next < cursor + width ? next : cursor + width
    out.push({ lo: cursor, hi })
    cursor = hi
  }
  return out
}

/**
 * Keep internal_transactions partitioned INTERNAL_TX_PARTITION_AHEAD widths past
 * the chain position, seeding the ladder on first run. No-op while the feature is
 * off, so OFF leaves no footprint.
 *
 * `anchorBlock` is the block the indexer is about to write. index.ts passes the
 * resolved resume block at boot; the retention interval passes nothing and the
 * position is read from `blocks`. It is NOT read from `blocks` at boot: on a fresh
 * database that table is empty, and the first boot ritual of this code seeded
 * `internal_transactions_p_0 … p_50400` — a ladder at genesis — exactly the way.
 * With nothing to anchor on, do nothing; the writer degrades (warns, skips the
 * block's rows) rather than failing a block if a range is ever missing.
 */
export async function ensureInternalTxPartitions(anchorBlock?: number): Promise<void> {
  if (!indexerConfig.internalTx.enabled) return
  const db = getDb()
  const { blocks: width, ahead } = indexerConfig.internalTx.partitions
  let fromBlock = anchorBlock ?? 0
  if (!fromBlock) {
    const maxRow = await db.execute(sql`SELECT COALESCE(MAX(number), 0)::bigint AS m FROM blocks`)
    fromBlock = Number((Array.from(maxRow)[0] as Record<string, unknown>).m) || 0
  }
  if (!fromBlock) return
  const existing = await listPartitions('internal_transactions', db)
  const ranges = partitionRangesToCreate(existing, width, fromBlock, fromBlock + ahead * width)
  let created = 0
  for (const { lo, hi } of ranges) {
    const name = `internal_transactions_p_${lo}`
    try {
      await db.execute(sql.raw(
        `CREATE TABLE IF NOT EXISTS ${name} PARTITION OF internal_transactions FOR VALUES FROM (${lo}) TO (${hi})`,
      ))
      created++
    } catch (err) {
      console.warn(`[indexer] internal_transactions partition ${name} warning:`, dbErrorMessage(err))
      break
    }
  }
  if (created > 0) {
    console.log(`[indexer] ensured ${created} internal_transactions partition(s) up to block ${ranges[ranges.length - 1].hi}`)
  }
}
