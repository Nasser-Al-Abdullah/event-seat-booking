import { Controller, Get, Inject, Injectable, Module, Param } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema';
import { DB } from '../core/tokens';
import { AppError } from '../common/errors';
import { isUuid, UserId } from '../common/request';
import { SharedQuery } from '../common/shared-query';
import { EVENT_ID, SECTIONS } from '../event';

export type SeatStatus = 'free' | 'held' | 'booked' | 'mine';

@Injectable()
export class EventsService {
  /** Every open page asks for the seat map every 1.5 seconds, and it is the same for all of them. */
  private readonly seatMap = new SharedQuery(() => this.loadSeats(EVENT_ID));

  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async getEvent(eventId: string) {
    const event = isUuid(eventId)
      ? await this.db.selectFrom('events').selectAll().where('id', '=', eventId).executeTakeFirst()
      : undefined;
    if (!event) throw new AppError(404, 'EVENT_NOT_FOUND', `Event ${eventId} does not exist`);
    return event;
  }

  async assertExists(eventId: string): Promise<void> {
    await this.getEvent(eventId);
  }

  /**
   * Seat status as the caller sees it. A seat with a hold sticker is "held" (or "mine"
   * when the hold is the caller's); a seat with a booking is "booked"; otherwise "free".
   */
  async getSeats(eventId: string, userId: string) {
    // One event is on sale. Only an unknown id needs a lookup, to answer 404.
    if (eventId !== EVENT_ID) await this.assertExists(eventId);
    const rows = eventId === EVENT_ID ? await this.seatMap.get() : await this.loadSeats(eventId);

    return rows.map((r) => {
      let status: SeatStatus = 'free';
      if (r.booking_id) status = 'booked';
      else if (r.hold_id) status = r.holder === userId ? 'mine' : 'held';
      return { seatId: r.seat_id, section: r.section, row: r.row_no, number: r.seat_no, status };
    });
  }

  private loadSeats(eventId: string) {
    return this.db
      .selectFrom('seats as s')
      .leftJoin('holds as h', 'h.id', 's.hold_id')
      .select(['s.seat_id', 's.section', 's.row_no', 's.seat_no', 's.hold_id', 's.booking_id', 'h.user_id as holder'])
      .where('s.event_id', '=', eventId)
      .orderBy('s.section')
      .orderBy('s.row_no')
      .orderBy('s.seat_no')
      .execute();
  }
}

@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get(':eventId')
  async getEvent(@Param('eventId') eventId: string, @UserId() _userId: string) {
    const e = await this.events.getEvent(eventId);
    return {
      id: e.id,
      name: e.name,
      startsAt: e.starts_at.toISOString(),
      timezone: e.timezone,
      sections: SECTIONS,
    };
  }

  @Get(':eventId/seats')
  getSeats(@Param('eventId') eventId: string, @UserId() userId: string) {
    return this.events.getSeats(eventId, userId);
  }
}

@Module({
  controllers: [EventsController],
  providers: [EventsService],
  exports: [EventsService],
})
export class EventsModule {}
