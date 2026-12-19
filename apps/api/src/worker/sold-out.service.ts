import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import type { Database } from '../db/schema';
import { DB } from '../core/tokens';
import { lockSections } from './section-lock';

/**
 * When every seat in a section is booked, nobody waiting there can ever get an offer
 * (bookings are final), so their entries are closed with reason 'sold_out'.
 */
@Injectable()
export class SoldOutService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  /** Returns how many waiting entries were closed. One statement, so safe to repeat. */
  async check(eventId: string, section: string): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      await lockSections(trx, eventId, [section]);
      const closed = await trx
        .updateTable('waitlist_entries')
        .set({ status: 'cancelled', cancel_reason: 'sold_out', ended_at: sql`clock_timestamp()` })
        .where('event_id', '=', eventId)
        .where('section', '=', section)
        .where('status', '=', 'waiting')
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('seats')
                .select('seat_id')
                .where('event_id', '=', eventId)
                .where('section', '=', section)
                .where('booking_id', 'is', null), // free or only held: could still come back
            ),
          ),
        )
        .executeTakeFirst();
      return Number(closed.numUpdatedRows);
    });
  }
}
