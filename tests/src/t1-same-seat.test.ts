/** T1: 200 users ask for the same seat at the same moment, through both API instances. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { db, findInconsistencies, hold, newUser, resetDatabase } from './helpers';

beforeAll(resetDatabase);
afterAll(() => db.end());

it('T1: 200 users hold the same seat: exactly one succeeds, 199 get SEAT_UNAVAILABLE', async () => {
  const results = await Promise.all(Array.from({ length: 200 }, () => hold(newUser('t1'), ['C-5-5'])));

  expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  const refused = results.filter((r) => r.status === 409);
  expect(refused).toHaveLength(199);
  for (const r of refused) expect(r.json.error).toMatchObject({ code: 'SEAT_UNAVAILABLE', unavailable: ['C-5-5'] });
  expect(new Set(results.map((r) => r.headers.get('x-instance')))).toEqual(new Set(['api-1', 'api-2']));

  // The refused requests left nothing behind (R3).
  expect((await db.query('SELECT 1 FROM holds')).rowCount).toBe(1);
  expect(await findInconsistencies()).toEqual([]);
});
