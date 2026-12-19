import { Controller, Delete, HttpCode, Inject, Module, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema';
import { DB } from '../core/tokens';
import { AppError } from '../common/errors';
import { IdempotencyKey, isUuid, parseHoldBody, requestFingerprint, UserId } from '../common/request';
import { ApiResult, IdempotencyService } from '../core/idempotency.service';
import { RateLimitService } from '../core/rate-limit.service';
import { Jobs } from '../queue/jobs';
import { EventsModule, EventsService } from '../events/events.module';
import { EVENT_ID } from '../event';
import { HoldsService } from './holds.service';

function send(res: Response, result: ApiResult): unknown {
  res.status(result.status);
  for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
  return result.body;
}

const holdNotFound = (holdId: string) => new AppError(404, 'HOLD_NOT_FOUND', `Hold ${holdId} not found`);

@Controller()
export class HoldsController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly holds: HoldsService,
    private readonly events: EventsService,
    private readonly idempotency: IdempotencyService,
    private readonly rateLimit: RateLimitService,
    private readonly jobs: Jobs,
  ) {}

  @Post('events/:eventId/holds')
  async create(
    @Param('eventId') eventId: string,
    @UserId() userId: string,
    @IdempotencyKey() key: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    // R8 first: every hold request counts, including invalid ones and replays.
    await this.rateLimit.consumeHoldRequest(userId);
    const seatIds = parseHoldBody(req.body);
    await this.events.assertExists(eventId);

    const result = await this.idempotency.run({
      userId,
      key,
      fingerprint: requestFingerprint(req),
      work: (trx) => this.holds.create(trx, eventId, userId, seatIds),
    });
    // After COMMIT: remind a worker to end this hold in 10 minutes. (A replay adds a second
    // reminder; ending a hold twice does nothing.)
    if (result.status === 201) {
      const { holdId, expiresAt } = result.body as { holdId: string; expiresAt: string };
      this.jobs.endHoldAt(holdId, new Date(expiresAt));
    }
    return send(res, result);
  }

  @Post('holds/:holdId/confirm')
  async confirm(
    @Param('holdId') holdId: string,
    @UserId() userId: string,
    @IdempotencyKey() key: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!isUuid(holdId)) throw holdNotFound(holdId);
    const result = await this.idempotency.run({
      userId,
      key,
      fingerprint: requestFingerprint(req),
      work: (trx) => this.holds.confirm(trx, holdId, userId),
    });
    if (result.status === 200) {
      const { seatIds } = result.body as { seatIds: string[] };
      for (const section of new Set(seatIds.map((id) => id.split('-')[0]))) this.jobs.checkSoldOut(EVENT_ID, section);
    }
    return send(res, result);
  }

  @Delete('holds/:holdId')
  @HttpCode(204)
  async cancel(@Param('holdId') holdId: string, @UserId() userId: string): Promise<void> {
    if (!isUuid(holdId)) throw holdNotFound(holdId);
    await this.db.transaction().execute((trx) => this.holds.cancel(trx, holdId, userId));
    this.jobs.endHoldIn(holdId, 0); // after COMMIT: release the seats now
  }
}

@Module({
  imports: [EventsModule],
  controllers: [HoldsController],
  providers: [HoldsService],
  exports: [HoldsService],
})
export class HoldsModule {}
