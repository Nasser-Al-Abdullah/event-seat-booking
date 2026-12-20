import { Controller, Get, Inject, Module } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import type { Database } from '../db/schema';
import { DB } from '../core/tokens';
import { UserId } from '../common/request';

/**
 * Everything the page needs about the caller in one request. The page polls this, which is
 * how it notices a waitlist offer (activeHold.fromWaitlist = true).
 */
@Controller('me')
export class MeController {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  @Get()
  async me(@UserId() userId: string) {
    const [clock, hold, bookings, entries] = await Promise.all([
      // The clock that decides when a hold ends, so the page can count down correctly on a
      // computer whose own clock is wrong.
      sql<{ now: Date }>`select clock_timestamp() as now`.execute(this.db),

      // A hold past its expiry is not shown, even if the worker has not processed it yet.
      this.db
        .selectFrom('holds')
        .select(['id', 'seat_ids', 'expires_at', 'from_waitlist'])
        .where('user_id', '=', userId)
        .where('status', '=', 'active')
        .where('expires_at', '>', sql<Date>`clock_timestamp()`)
        .executeTakeFirst(),

      this.db
        .selectFrom('bookings')
        .select(['id', 'seat_ids', 'created_at'])
        .where('user_id', '=', userId)
        .orderBy('created_at')
        .execute(),

      // Position = place in line among people still waiting in that section.
      this.db
        .with('line', (db) =>
          db
            .selectFrom('waitlist_entries')
            .select((eb) => [
              'id',
              eb.fn.agg<string>('row_number').over((o) => o.partitionBy(['event_id', 'section']).orderBy('joined_seq')).as('position'),
            ])
            .where('status', '=', 'waiting'),
        )
        .selectFrom('waitlist_entries as w')
        .leftJoin('line', 'line.id', 'w.id')
        .select(['w.id', 'w.section', 'w.seat_count', 'w.status', 'w.cancel_reason', 'w.offer_hold_id', 'line.position'])
        .where('w.user_id', '=', userId)
        // Entries the user cancelled themselves are history; sold-out ones are shown so the page can say why.
        .where((eb) => eb.or([eb('w.status', '!=', 'cancelled'), eb('w.cancel_reason', '=', 'sold_out')]))
        .orderBy('w.joined_seq')
        .execute(),
    ]);

    return {
      serverTime: clock.rows[0]!.now.toISOString(),
      activeHold: hold
        ? {
            holdId: hold.id,
            seatIds: hold.seat_ids,
            expiresAt: hold.expires_at.toISOString(),
            fromWaitlist: hold.from_waitlist,
          }
        : null,
      bookings: bookings.map((b) => ({ bookingId: b.id, seatIds: b.seat_ids, createdAt: b.created_at.toISOString() })),
      waitlist: entries.map((e) => ({
        entryId: e.id,
        section: e.section,
        count: e.seat_count,
        status: e.status,
        position: e.position === null ? null : Number(e.position),
        cancelReason: e.cancel_reason,
        offerHoldId: e.offer_hold_id,
      })),
    };
  }
}

@Module({ controllers: [MeController] })
export class MeModule {}
