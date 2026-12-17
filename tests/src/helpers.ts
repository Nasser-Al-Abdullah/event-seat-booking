import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import pg from 'pg';

// Same .env as docker compose, so a changed host port only needs to be set once.
config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

export const API_URL = process.env.API_URL ?? 'http://localhost:8080';
export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://booking:booking@localhost:55432/booking';
export const EVENT_ID = '00000000-0000-4000-8000-000000000001';

/** Direct database access, for setup and for checking results at the source. */
export const db = new pg.Pool({ connectionString: DATABASE_URL, max: 5 });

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
