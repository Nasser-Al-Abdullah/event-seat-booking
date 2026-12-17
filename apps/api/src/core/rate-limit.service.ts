import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { AppError } from '../common/errors';
import { REDIS } from './tokens';

const HOLD_LIMIT = 10;
const WINDOW_MS = 60_000;

/**
 * Sliding-window log, run as one Lua script so it is atomic inside Redis.
 * One sorted set per user: each accepted request is a member scored by its time.
 *
 * Why not a simple counter per clock minute (INCR + EXPIRE)? Its windows reset on the
 * minute: 10 requests at 12:00:59 and 10 more at 12:01:00 would all pass, 20 in two
 * seconds. The log counts the 60 seconds before *this* request, whenever it arrives.
 *
 * Time comes from Redis (TIME), so both API instances share one clock.
 * Rejected requests are not recorded, so waiting out Retry-After always works.
 */
const SLIDING_WINDOW = `
local now_parts = redis.call('TIME')
local now = tonumber(now_parts[1]) * 1000 + math.floor(tonumber(now_parts[2]) / 1000)
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) < limit then
  redis.call('ZADD', KEYS[1], now, ARGV[3])
  redis.call('PEXPIRE', KEYS[1], window)
  return {1, 0}
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return {0, tonumber(oldest[2]) + window - now}
`;

@Injectable()
export class RateLimitService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** R8: at most 10 hold requests per user per minute, across all API instances. */
  async consumeHoldRequest(userId: string): Promise<void> {
    const [allowed, retryInMs] = (await this.redis.eval(
      SLIDING_WINDOW,
      1,
      `ratelimit:holds:${userId}`,
      HOLD_LIMIT,
      WINDOW_MS,
      randomUUID(),
    )) as [number, number];

    if (allowed === 1) return;
    const retryAfter = Math.max(1, Math.ceil(retryInMs / 1000));
    throw new AppError(
      429,
      'RATE_LIMITED',
      `Too many hold requests. Try again in ${retryAfter} seconds`,
      { retryAfterSeconds: retryAfter },
      { 'Retry-After': String(retryAfter) },
    );
  }
}
