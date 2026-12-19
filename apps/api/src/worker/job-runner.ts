import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import { requireEnv } from '../db/database';
import { JobData, Jobs, JobType, QUEUE_NAME } from '../queue/jobs';
import { ReleaseService } from './release.service';
import { SoldOutService } from './sold-out.service';
import { SweeperService } from './sweeper.service';

const SWEEP_EVERY_MS = 10_000;

/** Takes jobs from the queue and calls the service that does the work. No business rules here. */
@Injectable()
export class JobRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Worker');
  private worker?: Worker<JobData, void, JobType>;

  constructor(
    private readonly jobs: Jobs,
    private readonly release: ReleaseService,
    private readonly soldOut: SoldOutService,
    private readonly sweeper: SweeperService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // The schedule lives in Redis under one name: two workers still make one sweep per interval.
    await this.jobs.queue.upsertJobScheduler('sweep', { every: SWEEP_EVERY_MS }, { name: 'sweep', opts: { attempts: 1, removeOnComplete: true } });

    this.worker = new Worker<JobData, void, JobType>(QUEUE_NAME, (job) => this.run(job), {
      connection: { url: requireEnv('REDIS_URL'), maxRetriesPerRequest: null },
      concurrency: 10,
      // Crash recovery: a worker renews its claim on a job while it runs. If it dies, the claim
      // ends after lockDuration and the other worker picks the job up at its next check.
      lockDuration: 10_000,
      stalledInterval: 5_000,
      maxStalledCount: 3,
    });
    this.worker.on('error', (err) => this.logger.error(err.message));
    this.worker.on('stalled', (id) => this.logger.warn(`job ${id}: its worker died, taking it over`));
    this.worker.on('failed', (job, err) => {
      const final = !job || job.attemptsMade >= (job.opts.attempts ?? 1);
      const text = `${job?.name} ${JSON.stringify(job?.data)} failed (try ${job?.attemptsMade}): ${err.message}`;
      if (final) this.logger.error(`GAVE UP: ${text}`); // what an alert should watch for
      else this.logger.warn(text);
    });
    this.logger.log('ready');
  }

  private async run(job: Job<JobData, void, JobType>): Promise<void> {
    switch (job.name) {
      case 'end-hold':
        return this.endHold(job.data.holdId!);
      case 'check-sold-out': {
        const { eventId, section } = job.data;
        const closed = await this.soldOut.check(eventId!, section!);
        if (closed) this.logger.log(`section ${section} sold out: closed ${closed} waiting entries`);
        return;
      }
      case 'sweep': {
        const found = await this.sweeper.sweep();
        if (found) this.logger.warn(`sweep found ${found} unfinished items`);
        return;
      }
      default:
        throw new Error(`Unknown job type ${String(job.name)}`);
    }
  }

  private async endHold(holdId: string): Promise<void> {
    const result = await this.release.endHold(holdId);
    if (result.outcome === 'not-due') {
      // The API server's clock runs a little ahead of the database's. The database decides.
      this.jobs.endHoldIn(holdId, result.retryInMs + 5);
    } else if (result.outcome === 'released') {
      // An offer is a hold too, so it needs its own expiry.
      for (const offer of result.offers) this.jobs.endHoldAt(offer.holdId, offer.expiresAt);
      this.logger.log(`hold ${holdId} ended: ${result.offers.length} offers, ${result.backOnSale.length} seats back on sale`);
    }
  }

  /** Finish the jobs in progress, take no new ones. Nest calls this before onApplicationShutdown, where the connections close. */
  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
