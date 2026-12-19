import { sql, Transaction } from 'kysely';
import type { Database } from '../db/schema';

/**
 * One worker at a time decides who gets seats in a section. Other workers wait here; people
 * holding or confirming seats do not (they never take this lock).
 *
 * The lock belongs to the transaction: COMMIT, ROLLBACK or a crashed worker (its connection
 * drops) all release it. A worker that freezes is cut off by the timeout below.
 * Sorted, so two workers that need several sections cannot wait for each other.
 */
export async function lockSections(trx: Transaction<Database>, eventId: string, sections: string[]): Promise<void> {
  await sql`SET LOCAL idle_in_transaction_session_timeout = '10s'`.execute(trx);
  for (const section of [...new Set(sections)].sort()) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`section:${eventId}:${section}`}, 0))`.execute(trx);
  }
}
