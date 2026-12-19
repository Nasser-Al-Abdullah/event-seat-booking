/** T5: the same Idempotency-Key twice gives one hold and identical answers. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { db, hold, newUser, resetDatabase } from './helpers';

beforeAll(resetDatabase);
afterAll(() => db.end());

const holdsOf = async (user: string) => (await db.query('SELECT id FROM holds WHERE user_id = $1', [user])).rowCount;

it('T5: one after the other', async () => {
  const user = newUser('t5');
  const first = await hold(user, ['E-1-1', 'E-1-2'], 'same-key');
  const second = await hold(user, ['E-1-1', 'E-1-2'], 'same-key');
  expect(first.status).toBe(201);
  expect([second.status, second.text]).toEqual([first.status, first.text]);
  expect(await holdsOf(user)).toBe(1);
});

it('T5: at the same time, on both instances (a double click)', async () => {
  for (let round = 1; round <= 10; round++) {
    const user = newUser('t5');
    const [a, b] = await Promise.all([hold(user, [`E-2-${round}`], 'same-key'), hold(user, [`E-2-${round}`], 'same-key')]);
    expect(a.status, a.text).toBe(201);
    expect([b.status, b.text]).toEqual([a.status, a.text]);
    expect(await holdsOf(user)).toBe(1);
  }
});

it('T5: a refusal is replayed too, even after the seat becomes free', async () => {
  const [owner, user] = [newUser('t5'), newUser('t5')];
  await hold(owner, ['E-3-1']);
  const first = await hold(user, ['E-3-1'], 'same-key');
  expect(first.status).toBe(409);
  await db.query(`UPDATE seats SET hold_id = NULL WHERE seat_id = 'E-3-1'`);
  const second = await hold(user, ['E-3-1'], 'same-key');
  expect([second.status, second.text]).toEqual([first.status, first.text]);
});
