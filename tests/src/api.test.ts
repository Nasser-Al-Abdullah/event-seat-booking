/**
 * API behaviour, endpoint by endpoint, against the running stack (step 3).
 * The concurrency proofs T1–T5 live in their own files (step 5).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, db, EVENT_ID, hold, newUser, resetDatabase, seatStatuses } from './helpers';

beforeAll(resetDatabase);
afterAll(() => db.end());

describe('health and routing', () => {
  it('reports Postgres and Redis as up', async () => {
    const res = await api('GET', '/health', { user: null });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: 'ok', database: 'up', redis: 'up' });
  });

  it('spreads requests over both API instances', async () => {
    const instances = new Set<string>();
    for (let i = 0; i < 10; i++) instances.add((await api('GET', '/health', { user: null })).headers.get('x-instance')!);
    expect([...instances].sort()).toEqual(['api-1', 'api-2']);
  });
});

describe('event and seats', () => {
  it('returns the event with its start time in UTC', async () => {
    const res = await api('GET', `/events/${EVENT_ID}`);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      id: EVENT_ID,
      name: 'Summer Concert',
      startsAt: '2027-06-20T17:00:00.000Z', // 20:00 in Amman (UTC+3)
      timezone: 'Asia/Amman',
      sections: ['A', 'B', 'C', 'D', 'E'],
    });
  });

  it('lists 500 seats, all free', async () => {
    const res = await api('GET', `/events/${EVENT_ID}/seats`);
    expect(res.status).toBe(200);
    expect(res.json).toHaveLength(500);
    expect(res.json[0]).toEqual({ seatId: 'A-1-1', section: 'A', row: 1, number: 1, status: 'free' });
    expect(res.json.every((s: { status: string }) => s.status === 'free')).toBe(true);
  });

  it('requires the X-User-Id header', async () => {
    const res = await api('GET', `/events/${EVENT_ID}/seats`, { user: null });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('INVALID_REQUEST');
  });

  it('answers 404 for an unknown event', async () => {
    const res = await api('GET', '/events/00000000-0000-4000-8000-000000000999');
    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe('EVENT_NOT_FOUND');
  });
});

describe('holding seats', () => {
  const alice = newUser('alice');
  const bob = newUser('bob');

  it('holds free seats for 10 minutes', async () => {
    const res = await hold(alice, ['A-1-2', 'A-1-1']);
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ seatIds: ['A-1-1', 'A-1-2'], status: 'active' });
    const minutes = (Date.parse(res.json.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9.5);
    expect(minutes).toBeLessThanOrEqual(10.05);
  });

  it('shows the seats as "mine" to the holder and "held" to everyone else', async () => {
    expect(await seatStatuses(alice, ['A-1-1', 'A-1-2'])).toEqual({ 'A-1-1': 'mine', 'A-1-2': 'mine' });
    expect(await seatStatuses(bob, ['A-1-1', 'A-1-2'])).toEqual({ 'A-1-1': 'held', 'A-1-2': 'held' });
  });

  it('gives the server time with /me, for the countdown', async () => {
    const { json } = await api('GET', '/me', { user: alice });
    expect(Math.abs(Date.parse(json.serverTime) - Date.now())).toBeLessThan(5000);
  });

  it('accepts a name in any script, sent as UTF-8 bytes in the header', async () => {
    const name = `ليلى-${newUser()}`;
    const header = Buffer.from(name, 'utf8').toString('latin1');
    expect((await hold(header, ['A-9-9'])).status).toBe(201);
    expect((await db.query(`SELECT user_id FROM holds WHERE 'A-9-9' = ANY(seat_ids)`)).rows).toEqual([{ user_id: name }]);
  });

  it('refuses a second active hold for the same user (R2)', async () => {
    const res = await hold(alice, ['A-2-1']);
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('ACTIVE_HOLD_EXISTS');
  });

  it('is all or nothing: one taken seat means nothing is held (R3)', async () => {
    const res = await hold(bob, ['A-1-2', 'A-1-3']);
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('SEAT_UNAVAILABLE');
    expect(res.json.error.unavailable).toEqual(['A-1-2']);
    expect(await seatStatuses(bob, ['A-1-3'])).toEqual({ 'A-1-3': 'free' });
  });

  it.each([
    ['no seats', { seatIds: [] }],
    ['more than 6 seats', { seatIds: ['B-1-1', 'B-1-2', 'B-1-3', 'B-1-4', 'B-1-5', 'B-1-6', 'B-1-7'] }],
    ['an unknown seat id', { seatIds: ['F-1-1'] }],
    ['duplicate seat ids', { seatIds: ['B-1-1', 'B-1-1'] }],
    ['no seatIds field', {}],
  ])('rejects a request with %s (400)', async (_, body) => {
    const res = await api('POST', `/events/${EVENT_ID}/holds`, { user: newUser(), body });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('INVALID_REQUEST');
  });

  it('rejects a body that is not JSON (400)', async () => {
    const res = await api('POST', `/events/${EVENT_ID}/holds`, { user: newUser(), rawBody: '{oops' });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('INVALID_REQUEST');
  });
});

describe('confirming and cancelling', () => {
  it('turns a hold into a booking', async () => {
    const carol = newUser('carol');
    const { json: h } = await hold(carol, ['C-1-1', 'C-1-2']);

    const res = await api('POST', `/holds/${h.holdId}/confirm`, { user: carol });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ bookingId: expect.any(String), seatIds: ['C-1-1', 'C-1-2'] });
    expect(await seatStatuses(newUser(), ['C-1-1', 'C-1-2'])).toEqual({ 'C-1-1': 'booked', 'C-1-2': 'booked' });

    const me = await api('GET', '/me', { user: carol });
    expect(me.json.activeHold).toBeNull();
    expect(me.json.bookings).toEqual([{ bookingId: res.json.bookingId, seatIds: ['C-1-1', 'C-1-2'], createdAt: expect.any(String) }]);

    const again = await api('POST', `/holds/${h.holdId}/confirm`, { user: carol });
    expect(again.status).toBe(409);
    expect(again.json.error.code).toBe('HOLD_NOT_ACTIVE');
  });

  it("answers 404 for someone else's hold, as if it did not exist", async () => {
    const { json: h } = await hold(newUser(), ['C-2-1']);
    const res = await api('POST', `/holds/${h.holdId}/confirm`, { user: newUser('intruder') });
    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe('HOLD_NOT_FOUND');
  });

  it('refuses to confirm a hold past its expiry time (R5)', async () => {
    const dave = newUser('dave');
    const { json: h } = await hold(dave, ['C-3-1']);
    await db.query(`UPDATE holds SET expires_at = now() - interval '1 second' WHERE id = $1`, [h.holdId]);

    const res = await api('POST', `/holds/${h.holdId}/confirm`, { user: dave });
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('HOLD_EXPIRED');
  });

  it('cancels an active hold once (R6)', async () => {
    const erin = newUser('erin');
    const { json: h } = await hold(erin, ['C-4-1']);

    const res = await api('DELETE', `/holds/${h.holdId}`, { user: erin });
    expect(res.status).toBe(204);
    expect((await api('GET', '/me', { user: erin })).json.activeHold).toBeNull();

    const again = await api('DELETE', `/holds/${h.holdId}`, { user: erin });
    expect(again.status).toBe(409);
    expect(again.json.error.code).toBe('HOLD_NOT_ACTIVE');
  });
});

describe('idempotency (R9)', () => {
  it('replays the first answer for the same key and creates one hold', async () => {
    const frank = newUser('frank');
    const first = await hold(frank, ['D-1-1'], 'key-1');
    const second = await hold(frank, ['D-1-1'], 'key-1');

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.text).toBe(first.text);
    const { rows } = await db.query('SELECT count(*)::int AS n FROM holds WHERE user_id = $1', [frank]);
    expect(rows[0].n).toBe(1);
  });

  it('answers 422 when the same key comes with a different body', async () => {
    const gina = newUser('gina');
    await hold(gina, ['D-2-1'], 'key-1');
    const res = await hold(gina, ['D-2-2'], 'key-1');
    expect(res.status).toBe(422);
    expect(res.json.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('replays a confirm instead of failing it', async () => {
    const hank = newUser('hank');
    const { json: h } = await hold(hank, ['D-3-1']);
    const first = await api('POST', `/holds/${h.holdId}/confirm`, { user: hank, key: 'confirm-1' });
    const second = await api('POST', `/holds/${h.holdId}/confirm`, { user: hank, key: 'confirm-1' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.text).toBe(first.text);
  });

  it('keeps keys separate per user', async () => {
    const a = await hold(newUser(), ['D-4-1'], 'shared-key');
    const b = await hold(newUser(), ['D-4-2'], 'shared-key');
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.json.holdId).not.toBe(a.json.holdId);
  });
});

describe('rate limit (R8)', () => {
  it('accepts 10 hold requests a minute and answers the 11th with 429 and Retry-After', async () => {
    const ivy = newUser('ivy');
    const instances = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const res = await api('POST', `/events/${EVENT_ID}/holds`, { user: ivy, body: {} }); // invalid, but counted
      expect(res.status).toBe(400);
      instances.add(res.headers.get('x-instance')!);
    }
    const res = await api('POST', `/events/${EVENT_ID}/holds`, { user: ivy, body: {} });
    expect(res.status).toBe(429);
    expect(res.json.error.code).toBe('RATE_LIMITED');
    const retryAfter = Number(res.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(instances.size).toBe(2); // the limit is shared across both instances
  });
});

describe('waitlist', () => {
  it('puts people in line per section and shows their position', async () => {
    const jack = newUser('jack');
    const kate = newUser('kate');

    const first = await api('POST', `/events/${EVENT_ID}/waitlist`, { user: jack, body: { section: 'E', count: 2 } });
    expect(first.status).toBe(201);
    expect(first.json).toEqual({ entryId: expect.any(String), section: 'E', count: 2, status: 'waiting', position: 1 });

    const second = await api('POST', `/events/${EVENT_ID}/waitlist`, { user: kate, body: { section: 'E', count: 1 } });
    expect(second.json.position).toBe(2);

    const me = await api('GET', '/me', { user: kate });
    expect(me.json.waitlist).toEqual([expect.objectContaining({ entryId: second.json.entryId, status: 'waiting', position: 2 })]);

    // Jack leaves: Kate moves up.
    expect((await api('DELETE', `/waitlist/${first.json.entryId}`, { user: jack })).status).toBe(204);
    expect((await api('GET', '/me', { user: kate })).json.waitlist[0].position).toBe(1);
    expect((await api('GET', '/me', { user: jack })).json.waitlist).toEqual([]);
  });

  it('allows one waiting entry per user per section', async () => {
    const liam = newUser('liam');
    await api('POST', `/events/${EVENT_ID}/waitlist`, { user: liam, body: { section: 'D', count: 1 } });
    const again = await api('POST', `/events/${EVENT_ID}/waitlist`, { user: liam, body: { section: 'D', count: 3 } });
    expect(again.status).toBe(409);
    expect(again.json.error.code).toBe('ALREADY_ON_WAITLIST');

    const otherSection = await api('POST', `/events/${EVENT_ID}/waitlist`, { user: liam, body: { section: 'C', count: 1 } });
    expect(otherSection.status).toBe(201);
  });

  it.each([
    ['an unknown section', { section: 'Z', count: 1 }],
    ['a count of 0', { section: 'A', count: 0 }],
    ['a count of 7', { section: 'A', count: 7 }],
  ])('rejects %s (400)', async (_, body) => {
    const res = await api('POST', `/events/${EVENT_ID}/waitlist`, { user: newUser(), body });
    expect(res.status).toBe(400);
  });

  it("answers 404 when leaving someone else's entry", async () => {
    const { json } = await api('POST', `/events/${EVENT_ID}/waitlist`, { user: newUser(), body: { section: 'B', count: 1 } });
    const res = await api('DELETE', `/waitlist/${json.entryId}`, { user: newUser('intruder') });
    expect(res.status).toBe(404);
  });
});
