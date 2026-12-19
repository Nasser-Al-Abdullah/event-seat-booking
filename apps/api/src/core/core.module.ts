import { Global, Inject, Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import type { Kysely } from 'kysely';
import Redis from 'ioredis';
import { createDb, requireEnv } from '../db/database';
import type { Database } from '../db/schema';
import { Jobs } from '../queue/jobs';
import { IdempotencyService } from './idempotency.service';
import { RateLimitService } from './rate-limit.service';
import { DB, REDIS } from './tokens';


/** Closes the connections last, after requests and jobs in progress are done (enableShutdownHooks). */
@Injectable()
class ConnectionCloser implements OnApplicationShutdown {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([this.db.destroy(), this.redis.quit()]);
  }
}

/** Shared infrastructure, available to every module without importing it. */
@Global()
@Module({
  providers: [
    { provide: DB, useFactory: () => createDb(requireEnv('DATABASE_URL'), Number(process.env.DB_POOL_SIZE ?? 20)) },
    { provide: REDIS, useFactory: () => new Redis(requireEnv('REDIS_URL'), { maxRetriesPerRequest: 2 }) },
    ConnectionCloser,
    IdempotencyService,
    RateLimitService,
    Jobs,
  ],
  exports: [DB, REDIS, IdempotencyService, RateLimitService, Jobs],
})
export class CoreModule {}
