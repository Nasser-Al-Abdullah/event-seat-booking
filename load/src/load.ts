/**
 * 1,000 users arrive within a minute. Each looks at the seat map, picks 1-4 random free seats,
 * holds them and confirms. There are only 500 seats, so most users must fail. The question is
 * whether any seat is sold twice, and how fast the answers are.
 *
 * Starts by deleting all holds, bookings and waitlist entries.
 *
 *   npm run load
 *   LOAD_USERS=1000 LOAD_SECONDS=2 npm run load     everyone at almost the same moment
 */
import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import pg from 'pg';

config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
const API_URL = process.env.API_URL ?? 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://booking:booking@localhost:55432/booking';
const USERS = Number(process.env.LOAD_USERS ?? 1000);
const SECONDS = Number(process.env.LOAD_SECONDS ?? 60);
const EVENT = '/events/00000000-0000-4000-8000-000000000001';

const latencies: Record<'seats' | 'hold' | 'confirm', number[]> = { seats: [], hold: [], confirm: [] };
const failures = new Map<string, number>();
const fail = (code: string): void => void failures.set(code, (failures.get(code) ?? 0) + 1);
let bookedByUsers = 0; // seats in the 200 answers; compared with the database at the end

async function call(kind: keyof typeof latencies, user: string, method: string, path: string, body?: unknown) {
  const started = performance.now();
  try {
    const res = await fetch(API_URL + path, {
      method,
      headers: { 'X-User-Id': user, 'Idempotency-Key': randomUUID(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json: any = await res.json();
    if (!res.ok) fail(json.error?.code ?? `HTTP_${res.status}`);
    return res.ok ? json : null;
  } catch (err) {
    fail(`NETWORK (${(err as any).cause?.code ?? (err as Error).message})`);
    return null;
  } finally {
    latencies[kind].push(performance.now() - started);
  }
}

async function simulateUser(n: number): Promise<void> {
  const user = `load-${n}-${randomUUID().slice(0, 8)}`;
  const seats: { seatId: string; status: string }[] | null = await call('seats', user, 'GET', `${EVENT}/seats`);
  if (!seats) return;
  const free = seats.filter((s) => s.status === 'free').map((s) => s.seatId);
  if (!free.length) return fail('NO_FREE_SEATS (nothing left to pick)');

  const picked: string[] = [];
  for (let want = Math.min(randomInt(1, 5), free.length); want > 0; want--) {
    picked.push(free.splice(randomInt(free.length), 1)[0]!);
  }
  const hold = await call('hold', user, 'POST', `${EVENT}/holds`, { seatIds: picked });
  if (!hold) return;
  const booking = await call('confirm', user, 'POST', `/holds/${hold.holdId}/confirm`);
  if (booking) bookedByUsers += booking.seatIds.length;
}

const p95 = (values: number[]) => {
  if (!values.length) return '-';
  const sorted = [...values].sort((a, b) => a - b);
  return `${sorted[Math.ceil(sorted.length * 0.95) - 1]!.toFixed(0)} ms`;
};

const db = new pg.Pool({ connectionString: DATABASE_URL, max: 2 });
await db.query(`
  BEGIN;
  UPDATE seats SET hold_id = NULL, booking_id = NULL;
  DELETE FROM waitlist_entries; DELETE FROM bookings; DELETE FROM holds; DELETE FROM idempotency_keys;
  COMMIT;`);

console.log(`${USERS} users arriving within ${SECONDS} s ...`);
const started = performance.now();
await Promise.all(Array.from({ length: USERS }, async (_, n) => {
  await new Promise((r) => setTimeout(r, Math.random() * SECONDS * 1000));
  await simulateUser(n);
}));
const total = (performance.now() - started) / 1000;

// From the bookings themselves. The seats table has one owner per seat, so it could never show a double.
const { rows: [result] } = await db.query(`
  WITH sold AS (SELECT seat_id, count(*) AS times FROM bookings, unnest(seat_ids) AS seat_id GROUP BY seat_id)
  SELECT (SELECT count(*)::int FROM sold) AS booked,
         (SELECT count(*)::int FROM sold WHERE times > 1) AS doubles,
         (SELECT count(*)::int FROM seats WHERE booking_id IS NOT NULL) AS marked`);
await db.end();

console.log(`
Seats booked       ${result.booked} of 500
Double bookings    ${result.doubles}
Failures by code   ${failures.size ? '' : 'none'}`);
for (const [code, n] of [...failures].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(5)}  ${code}`);
console.log(`p95 latency        ${p95(Object.values(latencies).flat())} (all requests)
  seat map         ${p95(latencies.seats)}
  hold             ${p95(latencies.hold)}
  confirm          ${p95(latencies.confirm)}
Total time         ${total.toFixed(1)} s`);

if (result.doubles > 0 || result.booked !== bookedByUsers || result.marked !== result.booked) {
  console.error(`\nWRONG: the users were told ${bookedByUsers} seats, bookings contain ${result.booked}, the seat map shows ${result.marked}`);
  process.exitCode = 1;
}
