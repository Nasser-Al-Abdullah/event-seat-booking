import { Injectable } from '@nestjs/common';
import { sql, Transaction } from 'kysely';
import type { Database } from '../db/schema';
import { AppError, isUniqueViolation, listSeats } from '../common/errors';
import type { ApiResult } from '../core/idempotency.service';

/**
 * Hold, confirm and cancel. Each method runs inside a transaction it is given, so the
 * caller (IdempotencyService) can save the answer in the same transaction.
 *
 * Time checks use clock_timestamp(), the real time at that moment. now() would be the
 * time the transaction *started*, which can be earlier if the statement waited for a lock.
 */
@Injectable()
export class HoldsService {
  /**
   * R1 + R2 + R3: all requested seats become this user's hold, or nothing changes.
   */
  async create(trx: Transaction<Database>, eventId: string, userId: string, seatIds: string[]): Promise<ApiResult> {
    // Sorted, so every transaction locks seats in the same order. Two people asking for
    // overlapping seats then queue behind each other instead of deadlocking.
    const seats = [...seatIds].sort();

    // The user's previous hold may be past its deadline while no worker has processed it yet
    // (workers down or busy). It must not block a new one. Its seats stay attached to it: the
    // worker still releases them, to the waitlist first.
    await trx
      .updateTable('holds')
      .set({ status: 'expired', ended_at: sql`clock_timestamp()` })
      .where('event_id', '=', eventId)
      .where('user_id', '=', userId)
      .where('status', '=', 'active')
      .where('expires_at', '<=', sql<Date>`clock_timestamp()`)
      .execute();

    // R2. The partial unique index holds_one_active_per_user refuses a second active hold,
    // even when two requests from the same user race on two API instances.
    let hold;
    try {
      hold = await trx
        .insertInto('holds')
        .values({ event_id: eventId, user_id: userId, seat_ids: seats })
        .returning(['id', 'seat_ids', 'status', 'expires_at'])
        .executeTakeFirstOrThrow();
    } catch (err) {
      if (isUniqueViolation(err, 'holds_one_active_per_user')) {
        throw new AppError(409, 'ACTIVE_HOLD_EXISTS', 'You already have an active hold. Confirm or cancel it first');
      }
      throw err;
    }

    // Lock the requested seat rows. Anyone else touching these seats now waits for us to
    // commit or roll back, then sees the result (Postgres re-reads the row after the wait).
    const current = await trx
      .selectFrom('seats')
      .select(['seat_id', 'hold_id', 'booking_id'])
      .where('event_id', '=', eventId)
      .where('seat_id', 'in', seats)
      .orderBy('seat_id')
      .forUpdate()
      .execute();

    // R3: all or nothing. Throwing rolls back the hold row inserted above.
    const unavailable = current.filter((s) => s.hold_id || s.booking_id).map((s) => s.seat_id);
    if (unavailable.length) {
      throw new AppError(
        409,
        'SEAT_UNAVAILABLE',
        `${unavailable.length === 1 ? 'Seat' : 'Seats'} ${listSeats(unavailable)} ${unavailable.length === 1 ? 'is' : 'are'} not free`,
        { unavailable },
      );
    }

    // R1. The guard repeats the check: even if the code above were wrong, a seat that
    // already has an owner is never overwritten.
    const updated = await trx
      .updateTable('seats')
      .set({ hold_id: hold.id })
      .where('event_id', '=', eventId)
      .where('seat_id', 'in', seats)
      .where('hold_id', 'is', null)
      .where('booking_id', 'is', null)
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows) !== seats.length) {
      throw new Error(`Hold ${hold.id}: expected to claim ${seats.length} seats, claimed ${updated.numUpdatedRows}`);
    }

    return {
      status: 201,
      body: {
        holdId: hold.id,
        seatIds: hold.seat_ids,
        status: hold.status,
        expiresAt: hold.expires_at.toISOString(),
      },
    };
  }

  /**
   * R5. The status guard makes confirm and expiry mutually exclusive: both change the same
   * holds row only WHERE status = 'active'. Postgres lets one of them change it first; the
   * other then finds the status already changed and matches nothing.
   */
  async confirm(trx: Transaction<Database>, holdId: string, userId: string): Promise<ApiResult> {
    const hold = await trx
      .updateTable('holds')
      .set({ status: 'confirmed', ended_at: sql`clock_timestamp()` })
      .where('id', '=', holdId)
      .where('user_id', '=', userId)
      .where('status', '=', 'active')
      .where('expires_at', '>', sql<Date>`clock_timestamp()`)
      .returning(['id', 'event_id', 'seat_ids'])
      .executeTakeFirst();

    if (!hold) throw await this.whyNotActive(trx, holdId, userId);

    const booking = await trx
      .insertInto('bookings')
      .values({ event_id: hold.event_id, user_id: userId, hold_id: hold.id, seat_ids: hold.seat_ids })
      .returning(['id', 'seat_ids'])
      .executeTakeFirstOrThrow();

    // Lock the seats in the same sorted order as create(). An UPDATE alone locks rows in whatever
    // order it finds them, and could deadlock with someone else's hold request for these seats.
    await trx
      .selectFrom('seats')
      .select('seat_id')
      .where('event_id', '=', hold.event_id)
      .where('hold_id', '=', hold.id)
      .orderBy('seat_id')
      .forUpdate()
      .execute();

    // Move the stickers: from "held by h" to "booked by b".
    const moved = await trx
      .updateTable('seats')
      .set({ hold_id: null, booking_id: booking.id })
      .where('event_id', '=', hold.event_id)
      .where('hold_id', '=', hold.id)
      .executeTakeFirst();
    if (Number(moved.numUpdatedRows) !== hold.seat_ids.length) {
      throw new Error(`Hold ${hold.id}: expected to book ${hold.seat_ids.length} seats, booked ${moved.numUpdatedRows}`);
    }

    return { status: 200, body: { bookingId: booking.id, seatIds: booking.seat_ids } };
  }

  /**
   * R6. Marks the hold cancelled. Its seats keep pointing at it until the release worker
   * (worker/release.service.ts) hands them to the waitlist or back on sale, in one transaction, so nobody can
   * grab them in between.
   */
  async cancel(trx: Transaction<Database>, holdId: string, userId: string): Promise<void> {
    const hold = await trx
      .updateTable('holds')
      .set({ status: 'cancelled', ended_at: sql`clock_timestamp()` })
      .where('id', '=', holdId)
      .where('user_id', '=', userId)
      .where('status', '=', 'active')
      .returning('id')
      .executeTakeFirst();

    if (!hold) {
      const err = await this.whyNotActive(trx, holdId, userId);
      // An active hold past its expiry can still be cancelled; only a missing or ended hold fails.
      throw err.code === 'HOLD_EXPIRED' ? new AppError(409, 'HOLD_NOT_ACTIVE', 'This hold has expired') : err;
    }
  }

  /** Explains why a hold could not be confirmed or cancelled. */
  private async whyNotActive(trx: Transaction<Database>, holdId: string, userId: string): Promise<AppError> {
    const hold = await trx
      .selectFrom('holds')
      .select(['status'])
      .where('id', '=', holdId)
      .where('user_id', '=', userId) // someone else's hold looks exactly like a missing one
      .executeTakeFirst();

    if (!hold) return new AppError(404, 'HOLD_NOT_FOUND', `Hold ${holdId} not found`);
    if (hold.status === 'active' || hold.status === 'expired') {
      return new AppError(409, 'HOLD_EXPIRED', 'This hold has expired');
    }
    return new AppError(409, 'HOLD_NOT_ACTIVE', `This hold is already ${hold.status}`);
  }
}
