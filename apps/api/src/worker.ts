import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CoreModule } from './core/core.module';
import { FaultInjection } from './worker/fault-injection';
import { JobRunner } from './worker/job-runner';
import { ReleaseService } from './worker/release.service';
import { SoldOutService } from './worker/sold-out.service';
import { SweeperService } from './worker/sweeper.service';

@Module({
  imports: [CoreModule],
  providers: [JobRunner, ReleaseService, SoldOutService, SweeperService, FaultInjection],
})
class WorkerModule {}

/** Entry point of the background worker. Same codebase as the API, no HTTP server. */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, { logger: ['log', 'warn', 'error'] });
  app.enableShutdownHooks();
}

void bootstrap();
