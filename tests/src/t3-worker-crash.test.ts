/**
 * T3: a worker process really dies (process.exit) in the middle of handing seats to the
 * waitlist, after its first offer is written. The job must be finished exactly once by
 * whichever worker takes it over.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  bookSectionExcept, cancel, db, eventually, findInconsistencies, joinWaitlist, me, mustHold, newUser, redis, resetDatabase,
} from './helpers';

beforeAll(resetDatabase);
afterAll(async () => {
  await db.end();
  redis.disconnect();
});

it('T3: a worker that crashes while giving seats away causes no lost and no double offers', async () => {
  const seats = ['A-1-1', 'A-1-2', 'A-1-3', 'A-1-4'];
  await bookSectionExcept('A', seats);
  const holder = newUser('holder');
  const holdId = await mustHold(holder, seats);
  const waiters = ['w1', 'w2', 'w3'].map(newUser);
  for (const w of waiters) await joinWaitlist(w, 'A', 2); // room for two of the three

  await redis.set(`fault:crash-after-offer:${holdId}`, '1', 'EX', 60);
  await cancel(holder, holdId);

  // The crash happened...
  const crashed = await eventually(async () => {
    const worker = await redis.get(`fault:crashed:${holdId}`);
    expect(worker).toMatch(/^worker-[12]$/);
    return worker;
  });
  // ...and left nothing behind: the half-written offer was rolled back.
  expect((await db.query('SELECT 1 FROM holds WHERE from_waitlist')).rowCount, `${crashed} crashed`).toBe(0);

  await eventually(async () => {
    expect((await me(waiters[0]!)).activeHold?.seatIds).toEqual(['A-1-1', 'A-1-2']);
    expect((await me(waiters[1]!)).activeHold?.seatIds).toEqual(['A-1-3', 'A-1-4']);
  }, 25_000);

  // Wait past another sweep: nothing is offered a second time.
  await new Promise((r) => setTimeout(r, 11_000));
  const { rows } = await db.query(`SELECT user_id, count(*)::int AS offers FROM holds WHERE from_waitlist GROUP BY user_id ORDER BY user_id`);
  expect(rows).toEqual(waiters.slice(0, 2).sort().map((user_id) => ({ user_id, offers: 1 })));
  expect((await me(waiters[2]!)).waitlist[0]).toMatchObject({ status: 'waiting', position: 1 });
  expect(await findInconsistencies()).toEqual([]);
}, 60_000);
