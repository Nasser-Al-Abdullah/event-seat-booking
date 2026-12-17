import { Controller, Get, Inject, Module, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Kysely, sql } from 'kysely';
import type Redis from 'ioredis';
import type { Database } from '../db/schema';
import { DB, REDIS } from '../core/tokens';
import { INSTANCE_ID } from '../instance';

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

/**
 * GET /health: 200 when Postgres and Redis both answer, 503 otherwise.
 * No X-User-Id needed: Docker and nginx call it, not users.
 */
@Controller('health')
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get()
  async health(@Res({ passthrough: true }) res: Response) {
    const [database, redis] = await Promise.all([
      withTimeout(sql`select 1`.execute(this.db), 2000).then(() => 'up', () => 'down'),
      withTimeout(this.redis.ping(), 2000).then(() => 'up', () => 'down'),
    ]);
    const ok = database === 'up' && redis === 'up';
    res.status(ok ? 200 : 503);
    return { status: ok ? 'ok' : 'degraded', database, redis, instance: INSTANCE_ID };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
