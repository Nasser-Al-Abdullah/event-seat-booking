import { sql } from 'kysely';
import { createDb } from './database';
import { EVENT_ID } from '../event';

/**
 * Creates the one event and its 500 seats. Safe to run any number of times:
 * existing rows are left alone (ON CONFLICT DO NOTHING), so a restart of the
 * stack never duplicates seats or frees seats that are already held or booked.
 */
async function main(): Promise<void> {
  const db = createDb();

  await db.transaction().execute(async (trx) => {
    // Let Postgres turn "20:00 in Amman" into UTC with its own timezone database,
    // instead of hard-coding an offset that could be wrong.
    await sql`
      INSERT INTO events (id, name, starts_at, timezone)
      VALUES (
        ${EVENT_ID},
        'Summer Concert',
        timestamp '2027-06-20 20:00' AT TIME ZONE 'Asia/Amman',
        'Asia/Amman'
      )
      ON CONFLICT (id) DO NOTHING
    `.execute(trx);

    // 5 sections x 10 rows x 10 seats, generated in one statement.
    await sql`
      INSERT INTO seats (event_id, seat_id, section, row_no, seat_no)
      SELECT ${EVENT_ID}::uuid, s.section || '-' || r || '-' || n, s.section, r, n
      FROM unnest(ARRAY['A', 'B', 'C', 'D', 'E']) AS s(section),
           generate_series(1, 10) AS r,
           generate_series(1, 10) AS n
      ON CONFLICT (event_id, seat_id) DO NOTHING
    `.execute(trx);
  });

  const { count } = await db
    .selectFrom('seats')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('event_id', '=', EVENT_ID)
    .executeTakeFirstOrThrow();
  console.log(`[seed] event ${EVENT_ID} ready with ${count} seats`);

  await db.destroy();
}

main().catch((err) => {
  console.error('[seed] failed', err);
  process.exit(1);
});
