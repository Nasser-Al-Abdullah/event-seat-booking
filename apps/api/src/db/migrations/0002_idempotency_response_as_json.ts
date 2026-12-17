import { Kysely, sql } from 'kysely';

/**
 * R9 says a replayed response must be identical to the first one. `jsonb` stores a parsed
 * form and reorders object keys, so a replay could come back with keys in a different order.
 * `json` keeps the exact text that was saved.
 *
 * A new migration, not an edit of 0001: databases that already ran 0001 would never see an edit.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE idempotency_keys ALTER COLUMN response_body TYPE json USING response_body::json`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE idempotency_keys ALTER COLUMN response_body TYPE jsonb USING response_body::jsonb`.execute(db);
}
