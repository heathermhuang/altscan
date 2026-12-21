import { sql, type SQL } from 'drizzle-orm'
import { parseWebhookSecretKey } from '@altscan/db'

type WebhookFields = {
  ownerAddress: string
  url: string
  watchAddress: string | null
  eventTypes: string[]
}

/**
 * Either the plaintext signing key, sha256(raw secret) in hex, for the indexer to seal; or, when the explorer has
 * WEBHOOK_SECRET_KEY, that key already sealed to an id reserved for the row (packages/db/webhook-secret.ts).
 */
export type NewWebhookRow = WebhookFields & ({ secret: string } | { id: number; secretEnc: string })

/**
 * WEBHOOK_SECRET_KEY on this service, read per request. null when unset: registration then stores the plaintext key,
 * which the indexer seals within a minute. 'malformed' when set but unusable: callers refuse rather than fall back to
 * plaintext, so a typo in the key cannot quietly turn sealing off.
 */
export function webhookSealKey(): Buffer | null | 'malformed' {
  try {
    return parseWebhookSecretKey(process.env.WEBHOOK_SECRET_KEY ?? '')
  } catch {
    return 'malformed'
  }
}

/**
 * The registration INSERT, naming its columns.
 *
 * drizzle's `insert(schema.webhooks)` lists every column schema.ts declares, so it
 * names `secret_enc`, which only the indexer's ensure-schema creates. An explorer
 * deployed ahead of that DDL (any upgrade crossing it, self-hosts included) would
 * then fail every registration. Naming the columns keeps the explorer independent
 * of indexer-owned columns.
 *
 * `event_types` is spelled as an ARRAY constructor: an array interpolated into
 * drizzle's `sql` becomes a row constructor, `($1, $2)`, not a text[].
 */
export function insertWebhookSql(row: NewWebhookRow): SQL {
  const events = sql.join(row.eventTypes.map((e) => sql`${e}`), sql`, `)
  if ('secretEnc' in row) {
    return sql`
    INSERT INTO webhooks (id, owner_address, url, watch_address, event_types, secret_enc)
    VALUES (${row.id}, ${row.ownerAddress}, ${row.url}, ${row.watchAddress}, ARRAY[${events}]::text[], ${row.secretEnc})
    RETURNING id
  `
  }
  return sql`
    INSERT INTO webhooks (owner_address, url, watch_address, event_types, secret)
    VALUES (${row.ownerAddress}, ${row.url}, ${row.watchAddress}, ARRAY[${events}]::text[], ${row.secret})
    RETURNING id
  `
}
