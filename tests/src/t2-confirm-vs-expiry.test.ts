/**
 * T2: confirm and expiry meet at the deadline, 50 times. Whoever wins, the result must be
 * complete: a booking with a confirmed hold, or an expired hold with no booking and free seats.
 *
 * The confirm is sent from 30 ms before to 30 ms after the deadline, so the rounds cover both
 * sides of it. At the same moment a worker is told to end the hold.
 */
import { Queue } from 'bullmq';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { confirm, db, eventually, findInconsistencies, mustHold, newUser, REDIS_URL, resetDatabase } from './helpers';

const ROUNDS = 50;
const DEADLINE_MS = 80;
const queue = new Queue('seat-work', { connection: { url: REDIS_URL } });

beforeAll(resetDatabase);
afterAll(async () => {
  await queue.close();
  await db.end();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

it(`T2: confirm against expiry, ${ROUNDS} rounds, always exactly one winner`, async () => {
  const wins = { confirmed: 0, expired: 0 };

  for (let round = 0; round < ROUNDS; round++) {
    const user = newUser('t2');
    const seats = [`D-${(round % 10) + 1}-${Math.floor(round / 10) * 2 + 1}`, `D-${(round % 10) + 1}-${Math.floor(round / 10) * 2 + 2}`];
    const holdId = await mustHold(user, seats);
    const offset = Math.round((round / (ROUNDS - 1)) * 60) - 30;

    await db.query(`UPDATE holds SET expires_at = clock_timestamp() + $2 * interval '1 millisecond' WHERE id = $1`, [holdId, DEADLINE_MS]);
    await sleep(DEADLINE_MS + offset);
    const [res] = await Promise.all([confirm(user, holdId), queue.add('end-hold', { holdId }, { removeOnComplete: true })]);

    const state = async () => (await db.query(
      `SELECT h.status, h.ended_at < h.expires_at AS ended_in_time,
              (SELECT count(*)::int FROM bookings b WHERE b.hold_id = h.id) AS bookings,
              (SELECT count(*)::int FROM seats s JOIN bookings b ON b.id = s.booking_id WHERE b.hold_id = h.id) AS booked_seats,
              (SELECT count(*)::int FROM seats s WHERE s.seat_id = ANY(h.seat_ids) AND s.hold_id IS NULL AND s.booking_id IS NULL) AS free_seats
         FROM holds h WHERE h.id = $1`, [holdId])).rows[0];

    if (res.status === 200) {
      wins.confirmed++;
      await sleep(20); // give the worker time to do damage, if it could
      expect(await state(), `round ${round}`).toEqual(
        { status: 'confirmed', ended_in_time: true, bookings: 1, booked_seats: 2, free_seats: 0 });
    } else {
      wins.expired++;
      expect(res.status, `round ${round}: ${res.text}`).toBe(409);
      expect(res.json.error.code).toBe('HOLD_EXPIRED');
      await eventually(async () => expect(await state(), `round ${round}`).toEqual(
        { status: 'expired', ended_in_time: false, bookings: 0, booked_seats: 0, free_seats: 2 }));
    }
  }

  expect(await findInconsistencies()).toEqual([]);
  console.log(`T2: confirm won ${wins.confirmed}, expiry won ${wins.expired}`);
  // If one side always won, the rounds never came near the deadline and proved nothing.
  expect(wins.confirmed).toBeGreaterThan(0);
  expect(wins.expired).toBeGreaterThan(0);
}, 60_000);
