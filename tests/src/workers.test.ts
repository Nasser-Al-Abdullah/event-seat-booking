/** The background workers (step 4): expiry, releasing seats, waitlist offers, sold out. */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bookSectionExcept, cancel, confirm, db, eventually, findInconsistencies, hold, joinWaitlist, me, mustHold, newUser,
  redis, resetDatabase, seatStatuses,
} from './helpers';

beforeEach(resetDatabase);
afterAll(async () => {
  await db.end();
  redis.disconnect();
});

const passDeadline = (holdId: string) =>
  db.query(`UPDATE holds SET expires_at = clock_timestamp() - interval '3 seconds' WHERE id = $1`, [holdId]);
const holdStatus = async (holdId: string) => (await db.query('SELECT status FROM holds WHERE id = $1', [holdId])).rows[0]?.status;

describe('ending a hold', () => {
  it('puts the seats back on sale right after a cancel (R6)', async () => {
    const alice = newUser('alice');
    const id = await mustHold(alice, ['A-1-1', 'A-1-2']);
    await cancel(alice, id);
    await eventually(async () =>
      expect(await seatStatuses(newUser(), ['A-1-1', 'A-1-2'])).toEqual({ 'A-1-1': 'free', 'A-1-2': 'free' }));
  });

  it('schedules the expiry for the exact deadline (R4)', async () => {
    const res = await hold(newUser(), ['A-1-1']);
    await eventually(async () => {
      const delayed = await redis.zrange('bull:seat-work:delayed', 0, -1);
      const jobs = await Promise.all(delayed.map((id: string) => redis.hgetall(`bull:seat-work:${id}`)));
      const job = jobs.find((j: Record<string, string>) => j.name === 'end-hold' && JSON.parse(j.data!).holdId === res.json.holdId);
      expect(job).toBeDefined();
      const firesAt = Number(job!.timestamp) + Number(job!.delay);
      expect(Math.abs(firesAt - Date.parse(res.json.expiresAt))).toBeLessThan(100);
    });
  });

  it('expires a hold even when its job was lost: the sweeper finds it', async () => {
    // Its real job is still 10 minutes away, so only the sweeper can notice this one.
    const id = await mustHold(newUser(), ['A-1-1']);
    await passDeadline(id);
    await eventually(async () => {
      expect(await holdStatus(id)).toBe('expired');
      expect(await seatStatuses(newUser(), ['A-1-1'])).toEqual({ 'A-1-1': 'free' });
    }, 15_000);
  });

  it('does not let an overdue hold block a new one while the workers are behind', async () => {
    const alice = newUser('alice');
    const old = await mustHold(alice, ['A-1-1']);
    await db.query(`UPDATE holds SET expires_at = clock_timestamp() WHERE id = $1`, [old]);

    const res = await hold(alice, ['A-2-2']); // at once, long before a worker looks at the old hold
    expect(res.status, res.text).toBe(201);
    expect(await holdStatus(old)).toBe('expired');
    await eventually(async () =>
      expect(await seatStatuses(alice, ['A-1-1', 'A-2-2'])).toEqual({ 'A-1-1': 'free', 'A-2-2': 'mine' }), 15_000);
  });
});

describe('waitlist offers (R7)', () => {
  it('counts seats that were already free plus the released ones, and prefers adjacent seats', async () => {
    await bookSectionExcept('A', ['A-1-1', 'A-5-4', 'A-5-5', 'A-5-6', 'A-9-9']);
    const alice = newUser('alice');
    const id = await mustHold(alice, ['A-5-5']);
    const bob = newUser('bob');
    const entryId = await joinWaitlist(bob, 'A', 3);

    await cancel(alice, id);
    await eventually(async () => {
      const { activeHold, waitlist } = await me(bob);
      expect(activeHold).toMatchObject({ seatIds: ['A-5-4', 'A-5-5', 'A-5-6'], fromWaitlist: true });
      const minutes = (Date.parse(activeHold.expiresAt) - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(9.9);
      expect(minutes).toBeLessThan(10.05);
      expect(waitlist).toEqual([expect.objectContaining({ entryId, status: 'offered', offerHoldId: activeHold.holdId })]);
    });
    expect((await confirm(bob, (await me(bob)).activeHold.holdId)).status).toBe(200); // an offer confirms like any hold
  });

  it('serves the line in order, skips who does not fit or already holds seats, and they keep their place', async () => {
    await bookSectionExcept('A', ['A-1-1', 'A-1-2', 'A-1-3']);
    const alice = newUser('alice');
    const id = await mustHold(alice, ['A-1-1', 'A-1-2', 'A-1-3']);
    const [tooBig, busy, first, second, third] = ['toobig', 'busy', 'first', 'second', 'third'].map(newUser) as [string, string, string, string, string];
    await joinWaitlist(tooBig, 'A', 4);
    await joinWaitlist(busy, 'A', 1);
    await mustHold(busy, ['B-1-1']);
    await joinWaitlist(first, 'A', 2);
    await joinWaitlist(second, 'A', 2); // 1 seat is left after `first`: does not fit
    await joinWaitlist(third, 'A', 1);

    await cancel(alice, id);
    await eventually(async () => expect((await me(third)).activeHold?.fromWaitlist).toBe(true));
    expect((await me(first)).activeHold.seatIds).toHaveLength(2);
    expect((await me(second)).waitlist[0]).toMatchObject({ status: 'waiting', position: 3 });
    expect((await me(tooBig)).waitlist[0]).toMatchObject({ status: 'waiting', position: 1 });
    expect((await me(busy)).waitlist[0]).toMatchObject({ status: 'waiting', position: 2 });
    expect(await findInconsistencies()).toEqual([]);
  });

  it('passes an ignored offer to the next person, and never offers twice to the same entry', async () => {
    await bookSectionExcept('A', ['A-1-1']);
    const [alice, bob, carol] = ['alice', 'bob', 'carol'].map(newUser) as [string, string, string];
    const id = await mustHold(alice, ['A-1-1']);
    await joinWaitlist(bob, 'A', 1);
    await joinWaitlist(carol, 'A', 1);

    await cancel(alice, id);
    const offer = await eventually(async () => {
      const { activeHold } = await me(bob);
      expect(activeHold).not.toBeNull();
      return activeHold;
    });
    await cancel(bob, offer.holdId);
    await eventually(async () => expect((await me(carol)).activeHold?.seatIds).toEqual(['A-1-1']));
    expect(await me(bob)).toMatchObject({ activeHold: null, waitlist: [{ status: 'offered' }] });
  });

  it('stays correct when many holds end at once on both workers', async () => {
    // 10 holders x 3 seats in section A, 20 people waiting for 1-3 seats, everything cancelled together.
    const rows = Array.from({ length: 10 }, (_, i) => i + 1);
    const seats = rows.flatMap((r) => [1, 2, 3].map((n) => `A-${r}-${n}`));
    await bookSectionExcept('A', seats);
    const holders = await Promise.all(rows.map(async (r) => {
      const user = newUser('holder');
      return { user, id: await mustHold(user, [`A-${r}-1`, `A-${r}-2`, `A-${r}-3`]) };
    }));
    for (let i = 0; i < 20; i++) await joinWaitlist(newUser('waiter'), 'A', (i % 3) + 1);

    await Promise.all(holders.map((h) => cancel(h.user, h.id)));
    await eventually(async () => {
      const { rows: pending } = await db.query(
        `SELECT 1 FROM seats s JOIN holds h ON h.id = s.hold_id WHERE h.status = 'cancelled'`);
      expect(pending).toHaveLength(0);
    }, 10_000);

    expect(await findInconsistencies()).toEqual([]);
    // 30 seats; 20 people asking 1,2,3,1,2,3... The first 15 ask for exactly 30.
    const { rows: [sum] } = await db.query(
      `SELECT coalesce(sum(seat_count), 0)::int AS seats, count(*)::int AS offers FROM waitlist_entries WHERE status = 'offered'`);
    const free = Object.values(await seatStatuses(newUser(), seats)).filter((s) => s === 'free').length;
    expect(sum.seats + free).toBe(30);
    expect(free).toBe(0); // nobody who fits is left waiting while seats go unused
  });
});

describe('sold out', () => {
  it('closes the waiting entries once the last seat is booked, not before', async () => {
    await bookSectionExcept('A', ['A-1-1', 'A-1-2']);
    const [alice, bob, carol] = ['alice', 'bob', 'carol'].map(newUser) as [string, string, string];
    const a = await mustHold(alice, ['A-1-1']);
    const b = await mustHold(bob, ['A-1-2']);
    await joinWaitlist(carol, 'A', 1);

    await confirm(alice, a);
    await new Promise((r) => setTimeout(r, 500));
    expect((await me(carol)).waitlist[0]).toMatchObject({ status: 'waiting' }); // bob's seat could still come back

    await confirm(bob, b);
    await eventually(async () =>
      expect((await me(carol)).waitlist[0]).toMatchObject({ status: 'cancelled', cancelReason: 'sold_out' }));
  });
});
