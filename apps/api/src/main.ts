import 'reflect-metadata';
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { ErrorFilter } from './common/error.filter';
import { CoreModule } from './core/core.module';
import { EventsModule } from './events/events.module';
import { HealthModule } from './health/health.module';
import { HoldsModule } from './holds/holds.module';
import { MeModule } from './me/me.module';
import { WaitlistModule } from './waitlist/waitlist.module';
import { INSTANCE_ID } from './instance';

@Module({
  imports: [CoreModule, EventsModule, HoldsModule, WaitlistModule, MeModule, HealthModule],
})
class ApiModule {}

/** Entry point of the HTTP API. (The background worker has its own: worker.ts.) */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(ApiModule, { logger: ['log', 'warn', 'error'] });

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Instance', INSTANCE_ID);
    next();
  });
  // The page (localhost:3000) calls the API (localhost:8080): a different origin, so CORS is needed.
  // maxAge: the browser asks permission (an OPTIONS request) once per URL, not before every poll.
  app.enableCors({ origin: true, exposedHeaders: ['Retry-After', 'X-Instance'], maxAge: 7200 });
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  new Logger('Api').log(`instance ${INSTANCE_ID} listening on ${port}`);
}

void bootstrap();
