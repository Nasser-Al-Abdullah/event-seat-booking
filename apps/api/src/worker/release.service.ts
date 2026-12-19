import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql, Transaction } from 'kysely';
import type { Database } from '../db/schema';
import { DB } from '../core/tokens';
import { FaultInjection } from './fault-injection';
import { pickSeats, SeatPosition } from './pick-seats';
import { lockSections } from './section-lock';

export interface Offer {
  holdId: string;
  entryId: string;
  userId: string;
  seatIds: string[];
  expiresAt: Date;
}

export type EndHoldResult =
  | { outcome: 'nothing-to-do' }
  | { outcome: 'not-due'; retryInMs: number }
  | { outcome: 'released'; offers: Offer[]; backOnSale: string[] };

/** Someone took a free seat between our plan and our lock. Plan again. */
class SeatsChanged extends Error {}

const MAX_TRIES = 5;
const DEADLOCK_DETECTED = '40P01';

/**
 * R4 + R6 + R7 + R10: ends a hold and hands its seats on.
 *
 * Everything happens in ONE transaction: expire the hold, create the offers, move the seats.
 * A crash anywhere before COMMIT undoes all of it, and the retried job starts from the
 * beginning. Running it again after COMMIT finds no seats attached to the hold and does
 * nothing. So the effect happens exactly once, however many times the job runs.
 */
@Injectable()
export class ReleaseService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly faults: FaultInjection,
  ) {}

  async endHold(holdId: string): Promise<EndHoldResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.transaction().execute((trx) => this.endHoldOnce(trx, holdId));
      } catch (err) {
        // Both are normal under load and fully rolled back. A deadlock is only possible between
        // two workers in different sections offering to the same users; Postgres stops one of them.
        const retryable = err instanceof SeatsChanged || (err as { code?: string }).code === DEADLOCK_DETECTED;
        if (!retryable || attempt >= MAX_TRIES) throw err;
      }
    }
  }

  private async endHoldOnce(trx: Transaction<Database>, holdId: string): Promise<EndHoldResult> {
    const hold = await trx.selectFrom('holds').select(['event_id', 'seat_ids']).where('id', '=', holdId).executeTakeFirst();
    if (!hold) return { outcome: 'nothing-to-do' };
    const eventId = hold.event_id;
    const sections = [...new Set(hold.seat_ids.map((id) => id.split('-')[0]))].sort();
    await lockSections(trx, eventId, sections);

    // R5: the exact opposite of confirm's condition (expires_at > clock_timestamp()).
    await trx
      .updateTable('holds')
      .set({ status: 'expired', ended_at: sql`clock_timestamp()` })
      .where('id', '=', holdId)
      .where('status', '=', 'active')
      .where('expires_at', '<=', sql<Date>`clock_timestamp()`)
      .execute();

    const now = await trx
      .selectFrom('holds')
      .select(['status', sql<number>`extract(epoch from expires_at - clock_timestamp())::float8 * 1000`.as('ms_left')])
      .where('id', '=', holdId)
      .executeTakeFirstOrThrow();
    if (now.status === 'active') return { outcome: 'not-due', retryInMs: Math.max(1, now.ms_left) };
    if (now.status === 'confirmed') return { outcome: 'nothing-to-do' };

    const attached = await trx
      .selectFrom('seats')
      .select('seat_id')
      .where('event_id', '=', eventId)
      .where('hold_id', '=', holdId)
      .execute();
    if (!attached.length) return { outcome: 'nothing-to-do' }; // already released by an earlier run
    const released = attached.map((s) => s.seat_id);

    // 1. Decide and create the offers. No seat is locked yet: HoldsService.create also inserts
    //    the hold first and locks seats second. The same order on both sides means a waiting
    //    user who is clicking Hold right now cannot deadlock with us.
    const offers: Offer[] = [];
    for (const section of sections) offers.push(...(await this.makeOffers(trx, eventId, section, holdId)));

    // 2. Lock every seat involved, in sorted order, and check the plan still holds.
    const offered = offers.flatMap((o) => o.seatIds);
    const touched = [...new Set([...released, ...offered])];
    const locked = await trx
      .selectFrom('seats')
      .select(['seat_id', 'hold_id', 'booking_id'])
      .where('event_id', '=', eventId)
      .where('seat_id', 'in', touched)
      .orderBy('seat_id')
      .forUpdate()
      .execute();
    if (locked.some((s) => s.booking_id || (s.hold_id && s.hold_id !== holdId))) throw new SeatsChanged();

    // 3. Move the seats: off the old hold, then onto the offers. Others see only the end result.
    await trx.updateTable('seats').set({ hold_id: null }).where('event_id', '=', eventId).where('hold_id', '=', holdId).execute();
    for (const offer of offers) {
      const moved = await trx
        .updateTable('seats')
        .set({ hold_id: offer.holdId })
        .where('event_id', '=', eventId)
        .where('seat_id', 'in', offer.seatIds)
        .where('hold_id', 'is', null)
        .where('booking_id', 'is', null)
        .executeTakeFirst();
      if (Number(moved.numUpdatedRows) !== offer.seatIds.length) {
        throw new Error(`Offer ${offer.holdId}: expected ${offer.seatIds.length} seats, moved ${moved.numUpdatedRows}`);
      }
    }

    return { outcome: 'released', offers, backOnSale: released.filter((id) => !offered.includes(id)) };
  }

  /** Walks the section's line in join order and gives an offer to everyone who fits. */
  private async makeOffers(trx: Transaction<Database>, eventId: string, section: string, holdId: string): Promise<Offer[]> {
    // Free = already free, plus the seats this hold is giving back.
    let free: SeatPosition[] = await trx
      .selectFrom('seats')
      .select(['seat_id', 'row_no', 'seat_no'])
      .where('event_id', '=', eventId)
      .where('section', '=', section)
      .where('booking_id', 'is', null)
      .where((eb) => eb.or([eb('hold_id', 'is', null), eb('hold_id', '=', holdId)]))
      .execute();

    // R2: someone with an active hold is skipped and keeps their place.
    const line = await trx
      .selectFrom('waitlist_entries as w')
      .select(['w.id', 'w.user_id', 'w.seat_count'])
      .where('w.event_id', '=', eventId)
      .where('w.section', '=', section)
      .where('w.status', '=', 'waiting')
      .where('w.seat_count', '<=', free.length)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('holds as h')
              .select('h.id')
              .whereRef('h.event_id', '=', 'w.event_id')
              .whereRef('h.user_id', '=', 'w.user_id')
              .where('h.status', '=', 'active'),
          ),
        ),
      )
      .orderBy('w.joined_seq')
      .execute();

    const offers: Offer[] = [];
    for (const candidate of line) {
      if (!free.length) break;
      const seats = pickSeats(free, candidate.seat_count);
      if (!seats) continue; // too big for what is left; the next person may fit

      // They may have left the line a moment ago. Locking the entry makes a "leave" wait for us.
      const entry = await trx
        .selectFrom('waitlist_entries')
        .select('id')
        .where('id', '=', candidate.id)
        .where('status', '=', 'waiting')
        .forUpdate()
        .executeTakeFirst();
      if (!entry) continue;

      // They may have made a hold a moment ago: the R2 index decides, and then we skip them.
      const seatIds = seats.map((s) => s.seat_id);
      const offer = await trx
        .insertInto('holds')
        .values({
          event_id: eventId,
          user_id: candidate.user_id,
          seat_ids: seatIds,
          from_waitlist: true,
          // Not the column defaults: now() is when the transaction began, and we may have waited
          // for the section lock since. An offer gets its full 10 minutes (R4).
          created_at: sql`statement_timestamp()`,
          expires_at: sql`statement_timestamp() + interval '10 minutes'`,
        })
        .onConflict((oc) => oc.columns(['event_id', 'user_id']).where('status', '=', 'active').doNothing())
        .returning(['id', 'expires_at'])
        .executeTakeFirst();
      if (!offer) continue;

      await this.faults.maybeCrash(holdId);

      await trx
        .updateTable('waitlist_entries')
        .set({ status: 'offered', offer_hold_id: offer.id, ended_at: sql`clock_timestamp()` })
        .where('id', '=', candidate.id)
        .execute();

      offers.push({ holdId: offer.id, entryId: candidate.id, userId: candidate.user_id, seatIds, expiresAt: offer.expires_at });
      free = free.filter((s) => !seatIds.includes(s.seat_id));
    }
    return offers;
  }
}
