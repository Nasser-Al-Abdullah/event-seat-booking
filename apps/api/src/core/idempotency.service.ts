import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql, Transaction } from 'kysely';
import type { Database } from '../db/schema';
import { AppError } from '../common/errors';
import { DB } from './tokens';

export interface ApiResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

interface RunOptions {
  userId: string;
  key: string | undefined;
  fingerprint: string;
  /** The actual work. Runs in the same transaction that records the answer. */
  work: (trx: Transaction<Database>) => Promise<ApiResult>;
}

/**
 * R9: the same Idempotency-Key from the same user within 24 hours returns the first
 * answer again and changes nothing; the same key with a different request is a 422.
 *
 * How it stays correct:
 * - The key row and the work commit in ONE transaction. Either both happened or neither,
 *   so a crash can never leave "hold created but answer not saved" (or the reverse).
 * - The key row is claimed first (INSERT ... ON CONFLICT DO NOTHING). A duplicate that
 *   arrives while the first is still running waits on the primary key until the first
 *   commits, then replays its answer. Two copies of one request never both do the work.
 * - Business errors (409 and friends) are answers too, and are saved and replayed: the
 *   work runs inside a SAVEPOINT, so its writes can be undone while the key row stays.
 *   Unexpected errors (5xx) roll everything back, so the client can simply retry.
 */
@Injectable()
export class IdempotencyService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async run({ userId, key, fingerprint, work }: RunOptions): Promise<ApiResult> {
    if (key === undefined) {
      return this.db.transaction().execute(work);
    }

    return this.db.transaction().execute(async (trx) => {
      // Keys older than 24 hours no longer count: forget them so the key can be reused.
      await trx
        .deleteFrom('idempotency_keys')
        .where('user_id', '=', userId)
        .where('key', '=', key)
        .where('created_at', '<', sql<Date>`now() - interval '24 hours'`)
        .execute();

      const claimed = await trx
        .insertInto('idempotency_keys')
        .values({ user_id: userId, key, request_hash: fingerprint })
        .onConflict((oc) => oc.columns(['user_id', 'key']).doNothing())
        .returning('key')
        .executeTakeFirst();

      if (!claimed) return this.replay(trx, userId, key, fingerprint);

      await sql`SAVEPOINT idempotent_work`.execute(trx);
      let result: ApiResult;
      try {
        result = await work(trx);
      } catch (err) {
        if (!(err instanceof AppError) || err.status >= 500) throw err;
        await sql`ROLLBACK TO SAVEPOINT idempotent_work`.execute(trx);
        result = { status: err.status, body: err.toBody(), headers: err.headers };
      }

      await trx
        .updateTable('idempotency_keys')
        .set({ status_code: result.status, response_body: JSON.stringify(result.body ?? null) })
        .where('user_id', '=', userId)
        .where('key', '=', key)
        .execute();

      return result;
    });
  }

  private async replay(
    trx: Transaction<Database>,
    userId: string,
    key: string,
    fingerprint: string,
  ): Promise<ApiResult> {
    const saved = await trx
      .selectFrom('idempotency_keys')
      .select(['request_hash', 'status_code', 'response_body'])
      .where('user_id', '=', userId)
      .where('key', '=', key)
      .executeTakeFirstOrThrow();

    if (saved.request_hash !== fingerprint) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
    }
    if (saved.status_code === null) {
      // Not reachable in practice: the first request saves its answer before it commits,
      // and we only see its row after that commit.
      throw new AppError(409, 'INVALID_REQUEST', 'The first request with this Idempotency-Key is still in progress');
    }
    return { status: saved.status_code, body: saved.response_body };
  }
}
