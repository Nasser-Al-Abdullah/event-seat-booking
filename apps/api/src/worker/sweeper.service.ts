import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import type { Database } from '../db/schema';
import { DB } from '../core/tokens';
import { Jobs } from '../queue/jobs';

/**
 * The safety net. Reads from Postgres what still needs doing and adds the normal jobs for it.
 * It changes nothing itself, so the logic for ending a hold lives in one place only.
 *
 * Normally it finds nothing. It matters when a job was lost: an API instance crashed between
 * COMMIT and adding the job, Redis lost data, or a job failed all its retries.
 */
@Injectable()
export class SweeperService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly jobs: Jobs,
  ) {}

  async sweep(): Promise<number> {
    // Still 'active' although the 10 minutes are over. The 2 seconds give the normal job a chance first.
    const overdue = await this.db
      .selectFrom('holds')
      .select('id')
      .where('status', '=', 'active')
      .where('expires_at', '<', sql<Date>`clock_timestamp() - interval '2 seconds'`)
      .execute();

    // Ended, but its seats were never released.
    const unreleased = await this.db
      .selectFrom('seats as s')
      .innerJoin('holds as h', 'h.id', 's.hold_id')
      .select('h.id')
      .distinct()
      .where('h.status', 'in', ['expired', 'cancelled'])
      .execute();

    // People waiting in a section where every seat is booked.
    const soldOut = await this.db
      .selectFrom('waitlist_entries as w')
      .select(['w.event_id', 'w.section'])
      .distinct()
      .where('w.status', '=', 'waiting')
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('seats as s')
              .select('s.seat_id')
              .whereRef('s.event_id', '=', 'w.event_id')
              .whereRef('s.section', '=', 'w.section')
              .where('s.booking_id', 'is', null),
          ),
        ),
      )
      .execute();

    for (const { id } of [...overdue, ...unreleased]) this.jobs.addFromSweep('end-hold', { holdId: id });
    for (const { event_id, section } of soldOut) this.jobs.addFromSweep('check-sold-out', { eventId: event_id, section });
    return overdue.length + unreleased.length + soldOut.length;
  }
}
