import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../core/tokens';
import { INSTANCE_ID } from '../instance';

/**
 * Test T3 needs a worker that really dies half-way. The test sets
 * `fault:crash-after-offer:<holdId>` in Redis; the worker handling that hold deletes the key
 * (so it happens once) and exits without any cleanup.
 *
 * Only active when ALLOW_FAULT_INJECTION=true. Never set that in production.
 */
@Injectable()
export class FaultInjection {
  private readonly enabled = process.env.ALLOW_FAULT_INJECTION === 'true';

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async maybeCrash(holdId: string): Promise<void> {
    if (!this.enabled) return;
    if ((await this.redis.del(`fault:crash-after-offer:${holdId}`)) !== 1) return;
    // Proof for the test that the crash really happened, and where.
    await this.redis.set(`fault:crashed:${holdId}`, INSTANCE_ID, 'EX', 600);
    new Logger('FaultInjection').warn(`crashing on purpose in the middle of releasing hold ${holdId}`);
    process.exit(1);
  }
}
