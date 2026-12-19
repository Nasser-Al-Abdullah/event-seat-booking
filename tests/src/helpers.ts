import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { Redis } from 'ioredis';
import pg from 'pg';

// Same .env as docker compose, so a changed host port only needs to be set once.
config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

export const API_URL = process.env.API_URL ?? 'http://localhost:8080';
export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://booking:booking@localhost:55432/booking';
export const EVENT_ID = '00000000-0000-4000-8000-000000000001';

export const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6380';

/** Direct database access, for setup and for checking results at the source. */
export const db = new pg.Pool({ connectionString: DATABASE_URL, max: 5 });

export const redis = new Redis(REDIS_URL, { lazyConnect: true });

/** A fresh user id per test, so rate limits and "one active hold" never leak between tests. */
export const newUser = (label = 'user') => `${label}-${randomUUID().slice(0, 8)}`;

export interface ApiResponse {
  status: number;
  headers: Headers;
  text: string;
  json: any;
}

export async function api(
  method: string,
  path: string,
  opts: { user?: string | null; body?: unknown; rawBody?: string; key?: string } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = {};
  if (opts.user !== null) headers['X-User-Id'] = opts.user ?? 'anonymous-tester';
  if (opts.key) headers['Idempotency-Key'] = opts.key;
  const body = opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(API_URL + path, { method, headers, body });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : undefined };
}

export const hold = (user: string, seatIds: string[], key?: string) =>
  api('POST', `/events/${EVENT_ID}/holds`, { user, body: { seatIds }, key });

/** Puts every seat back on sale and removes all holds, bookings and waitlist entries. */
export async function resetDatabase(): Promise<void> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE seats SET hold_id = NULL, booking_id = NULL');
    await client.query('DELETE FROM waitlist_entries');
    await client.query('DELETE FROM bookings');
    await client.query('DELETE FROM holds');
    await client.query('DELETE FROM idempotency_keys');
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function seatStatuses(user: string, seatIds: string[]): Promise<Record<string, string>> {
  const res = await api('GET', `/events/${EVENT_ID}/seats`, { user });
  const wanted = new Set(seatIds);
  return Object.fromEntries(
    (res.json as { seatId: string; status: string }[]).filter((s) => wanted.has(s.seatId)).map((s) => [s.seatId, s.status]),
  );
}

export const cancel = (user: string, holdId: string) => api('DELETE', `/holds/${holdId}`, { user });
export const confirm = (user: string, holdId: string) => api('POST', `/holds/${holdId}/confirm`, { user });
export const me = async (user: string) => (await api('GET', '/me', { user })).json;

export async function joinWaitlist(user: string, section: string, count: number): Promise<string> {
  const res = await api('POST', `/events/${EVENT_ID}/waitlist`, { user, body: { section, count } });
  if (res.status !== 201) throw new Error(`joining the waitlist failed: ${res.text}`);
  return res.json.entryId;
}

/** Holds seats and returns the hold id; fails loudly if the setup itself does not work. */
export async function mustHold(user: string, seatIds: string[]): Promise<string> {
  const res = await hold(user, seatIds);
  if (res.status !== 201) throw new Error(`holding ${seatIds} failed: ${res.text}`);
  return res.json.holdId;
}

/** Books every seat of a section except the given ones, directly in the database. */
export async function bookSectionExcept(section: string, keepFree: string[]): Promise<void> {
  await db.query(
    `WITH h AS (
       INSERT INTO holds (event_id, user_id, seat_ids, status, ended_at)
       VALUES ($1, 'setup', ARRAY['setup'], 'confirmed', now()) RETURNING id
     ), b AS (
       INSERT INTO bookings (event_id, user_id, hold_id, seat_ids) SELECT $1, 'setup', id, ARRAY['setup'] FROM h RETURNING id
     )
     UPDATE seats SET booking_id = (SELECT id FROM b) WHERE event_id = $1 AND section = $2 AND NOT seat_id = ANY($3)`,
    [EVENT_ID, section, keepFree],
  );
}

/** Background work is done "soon": check repeatedly until it is, or fail with the last error. */
export async function eventually<T>(check: () => Promise<T>, withinMs = 3000): Promise<T> {
  const deadline = Date.now() + withinMs;
  for (;;) {
    try {
      return await check();
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

/**
 * What must be true at any moment, whatever happened before. Returns the violations found:
 * seats whose owner does not list them, ended holds that still own seats, active holds and
 * bookings without all their seats.
 */
export async function findInconsistencies(): Promise<unknown[]> {
  const { rows } = await db.query(`
    SELECT 'seat not listed by its hold' AS problem, s.seat_id AS id
      FROM seats s JOIN holds h ON h.id = s.hold_id WHERE NOT s.seat_id = ANY(h.seat_ids)
    UNION ALL
    SELECT 'ended hold still owns a seat', s.seat_id
      FROM seats s JOIN holds h ON h.id = s.hold_id WHERE h.status <> 'active'
    UNION ALL
    SELECT 'active hold is missing seats', h.id::text FROM holds h
      WHERE h.status = 'active' AND cardinality(h.seat_ids) <> (SELECT count(*) FROM seats s WHERE s.hold_id = h.id)
    UNION ALL
    SELECT 'booking is missing seats', b.id::text FROM bookings b
      WHERE b.user_id <> 'setup' AND cardinality(b.seat_ids) <> (SELECT count(*) FROM seats s WHERE s.booking_id = b.id)
    UNION ALL
    SELECT 'waitlist hold without exactly one entry', h.id::text FROM holds h
      WHERE h.from_waitlist AND (SELECT count(*) FROM waitlist_entries w WHERE w.offer_hold_id = h.id) <> 1
  `);
  return rows;
}
