import { Body, Controller, Delete, HttpCode, Inject, Injectable, Module, Param, Post } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import type { Database } from '../db/schema';
import { DB } from '../core/tokens';
import { AppError, isUniqueViolation } from '../common/errors';
import { isUuid, parseWaitlistBody, UserId } from '../common/request';
import { EventsModule, EventsService } from '../events/events.module';

@Injectable()
export class WaitlistService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async join(eventId: string, userId: string, section: string, count: number) {
    let entry;
    try {
      entry = await this.db
        .insertInto('waitlist_entries')
        .values({ event_id: eventId, user_id: userId, section, seat_count: count })
        .returning(['id', 'section', 'seat_count', 'status', 'joined_seq'])
        .executeTakeFirstOrThrow();
    } catch (err) {
      if (isUniqueViolation(err, 'waitlist_one_waiting_per_user_section')) {
        throw new AppError(409, 'ALREADY_ON_WAITLIST', `You are already waiting for seats in section ${section}`);
      }
      throw err;
    }

    return {
      entryId: entry.id,
      section: entry.section,
      count: entry.seat_count,
      status: entry.status,
      position: await this.position(eventId, section, entry.joined_seq),
    };
  }

  /** 1 = next in line. Counts only people still waiting in that section. */
  async position(eventId: string, section: string, joinedSeq: string): Promise<number> {
    const { n } = await this.db
      .selectFrom('waitlist_entries')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('event_id', '=', eventId)
      .where('section', '=', section)
      .where('status', '=', 'waiting')
      .where('joined_seq', '<=', joinedSeq)
      .executeTakeFirstOrThrow();
    return Number(n);
  }

  /**
   * Leaving the line. Cancelling twice is fine (still 204). An entry that already got
   * its offer cannot be cancelled here: the offer is a hold, cancelled with DELETE /holds/:id.
   */
  async leave(entryId: string, userId: string): Promise<void> {
    const left = await this.db
      .updateTable('waitlist_entries')
      .set({ status: 'cancelled', cancel_reason: 'user', ended_at: sql`clock_timestamp()` })
      .where('id', '=', entryId)
      .where('user_id', '=', userId)
      .where('status', '=', 'waiting')
      .returning('id')
      .executeTakeFirst();
    if (left) return;

    const entry = await this.db
      .selectFrom('waitlist_entries')
      .select('status')
      .where('id', '=', entryId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (!entry) throw new AppError(404, 'WAITLIST_ENTRY_NOT_FOUND', `Waitlist entry ${entryId} not found`);
    if (entry.status === 'offered') {
      throw new AppError(409, 'WAITLIST_ENTRY_NOT_WAITING', 'This entry already received an offer; cancel the offer hold instead');
    }
    // status 'cancelled': already gone, nothing to do.
  }
}

@Controller()
export class WaitlistController {
  constructor(
    private readonly waitlist: WaitlistService,
    private readonly events: EventsService,
  ) {}

  @Post('events/:eventId/waitlist')
  async join(@Param('eventId') eventId: string, @UserId() userId: string, @Body() body: unknown) {
    const { section, count } = parseWaitlistBody(body);
    await this.events.assertExists(eventId);
    return this.waitlist.join(eventId, userId, section, count); // Nest answers POST with 201
  }

  @Delete('waitlist/:entryId')
  @HttpCode(204)
  async leave(@Param('entryId') entryId: string, @UserId() userId: string): Promise<void> {
    if (!isUuid(entryId)) throw new AppError(404, 'WAITLIST_ENTRY_NOT_FOUND', `Waitlist entry ${entryId} not found`);
    await this.waitlist.leave(entryId, userId);
  }
}

@Module({
  imports: [EventsModule],
  controllers: [WaitlistController],
  providers: [WaitlistService],
})
export class WaitlistModule {}
