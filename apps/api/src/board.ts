import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { Queue } from 'bullmq';
import express from 'express';
import { requireEnv } from './db/database';
import { QUEUE_NAME } from './queue/jobs';

/**
 * Optional developer tool: a web page showing the jobs in the queue (Bull Board).
 * Started only with `docker compose --profile tools up`. It has no login and can delete or
 * retry jobs, so compose publishes it on this machine only (127.0.0.1).
 */
const server = new ExpressAdapter();
createBullBoard({
  queues: [new BullMQAdapter(new Queue(QUEUE_NAME, { connection: { url: requireEnv('REDIS_URL') } }))],
  serverAdapter: server,
});

const port = Number(process.env.PORT ?? 3001);
express()
  .use('/', server.getRouter())
  .listen(port, () => console.log(`[board] listening on ${port}`));
