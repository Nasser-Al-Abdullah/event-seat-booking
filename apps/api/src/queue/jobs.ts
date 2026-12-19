import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { requireEnv } from '../db/database';

/** One queue (the line), three job types (the kinds of work waiting in it). */
export const QUEUE_NAME = 'seat-work';

export type JobType = 'end-hold' | 'check-sold-out' | 'sweep';
export interface JobData {
  holdId?: string;
  eventId?: string;
  section?: string;
}

/**
 * Adds background work. Always called AFTER the database transaction has committed.
 *
 * Postgres and Redis cannot commit together, so a crash right after COMMIT can lose a job.
 * That is fine: a job is only a reminder. What is left to do can always be read from
 * Postgres, and the sweeper does exactly that. For the same reason a failure to enqueue is
 * logged and never fails the user's request, whose result is already saved.
 *
 * Every job is safe to run twice, so adding a duplicate is harmless.
 */
@Injectable()
export class Jobs implements OnApplicationShutdown {
  private readonly logger = new Logger('Jobs');
  readonly queue = new Queue<JobData, void, JobType>(QUEUE_NAME, {
    connection: { url: requireEnv('REDIS_URL'), maxRetriesPerRequest: 2 },
    defaultJobOptions: {
      // A job that keeps failing (a "poison job") is tried 5 times: after 0.5, 1, 2 and 4 seconds.
      attempts: 5,
      backoff: { type: 'exponential', delay: 500 },
      removeOnComplete: { count: 200 }, // a short history for Bull Board
      removeOnFail: { count: 1000 }, // kept for inspection
    },
  });

  constructor() {
    this.queue.on('error', (err) => this.logger.error(`queue connection: ${err.message}`));
  }

  /** Ends the hold when its 10 minutes are over. The worker re-checks the time in Postgres. */
  endHoldAt(holdId: string, expiresAt: Date): void {
    this.endHoldIn(holdId, expiresAt.getTime() - Date.now());
  }

  /** delayMs = 0 means now, e.g. after a cancel. */
  endHoldIn(holdId: string, delayMs: number): void {
    this.add('end-hold', { holdId }, { delay: Math.max(0, Math.ceil(delayMs)) });
  }

  checkSoldOut(eventId: string, section: string): void {
    this.add('check-sold-out', { eventId, section });
  }

  /**
   * Used by the sweeper. The fixed job id means a job it already added is not added again
   * while it is still waiting. Removing it when it ends frees the id, so a later sweep can add it again.
   */
  addFromSweep(type: 'end-hold' | 'check-sold-out', data: JobData): void {
    const id = ['sweep', type, data.holdId ?? `${data.eventId}-${data.section}`].join('-');
    this.add(type, data, { jobId: id, removeOnComplete: true, removeOnFail: true });
  }

  private add(type: JobType, data: JobData, opts = {}): void {
    this.queue.add(type, data, opts).catch((err: Error) => {
      this.logger.error(`could not enqueue ${type} ${JSON.stringify(data)}; the sweeper will pick it up: ${err.message}`);
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}
