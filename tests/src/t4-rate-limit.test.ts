/** T4: one user sends 15 hold requests at once, spread over both instances. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { db, hold, newUser, resetDatabase } from './helpers';

beforeAll(resetDatabase);
afterAll(() => db.end());

it('T4: of 15 hold requests in a minute exactly 10 are accepted, the rest get 429', async () => {
  const user = newUser('t4');
  const results = await Promise.all(Array.from({ length: 15 }, (_, i) => hold(user, [`B-1-${(i % 10) + 1}`])));
  expect(new Set(results.map((r) => r.headers.get('x-instance')))).toEqual(new Set(['api-1', 'api-2']));

  const limited = results.filter((r) => r.status === 429);
  expect(limited).toHaveLength(5);
  for (const r of limited) {
    expect(r.json.error.code).toBe('RATE_LIMITED');
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
  }

  // "Accepted" = passed the limiter. One of the 10 gets the hold; R2 refuses the other 9.
  const accepted = results.filter((r) => r.status !== 429);
  expect(accepted.filter((r) => r.status === 201)).toHaveLength(1);
  expect(accepted.filter((r) => r.json.error?.code === 'ACTIVE_HOLD_EXISTS')).toHaveLength(9);
});
