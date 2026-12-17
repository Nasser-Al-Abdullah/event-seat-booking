# Decision log

Short entries, newest last. Each says what we chose, what else we considered, and why.
This feeds the README (assumptions) and DESIGN.md.

## D1. One monorepo, npm workspaces

- Chose: one repository with `apps/api`, `apps/web`, `tests`, `load`, managed by npm workspaces.
- Considered: separate repositories; Nx or Turborepo.
- Why: reviewers clone one thing and run one command. npm workspaces are built in;
  Nx/Turborepo add build caching we do not need for two apps.

## D2. API and worker share one NestJS codebase

- Chose: one NestJS app with two entry points (`main.ts` for HTTP, `worker.ts` for
  queue processors). Same Docker image, different start command.
- Considered: a separate worker project.
- Why: both need the same database code and the same state-transition rules
  (expire, release, offer). One copy of that logic means one place to get it right.

## D3. PostgreSQL is the source of truth; Redis is never trusted for correctness

- Chose: every rule about who owns a seat (R1, R2, R3, R5, R7) is enforced inside
  PostgreSQL transactions and constraints. Redis carries the queue (BullMQ) and the
  rate limiter (R8) only.
- Considered: Redis locks (for example Redlock) around seat changes.
- Why: a lock in one system protecting data in another can be lost (Redis restart,
  lock TTL running out during a slow query, network pause). Then two writers proceed.
  A database constraint cannot be "lost": the second write simply fails.

## D4. Host ports 55432 (Postgres) and 6380 (Redis)

- Why: avoids clashing with a Postgres or Redis already running on the reviewer's machine. 5433 was tried first and clashed with another local project's container, so we moved to an uncommon port.
- Both ports can be overridden with `POSTGRES_HOST_PORT` / `REDIS_HOST_PORT` in a `.env` file, so a clash never means editing the compose file.
- Considered and rejected: random host ports (`"0:5432"`). Docker picks a free port, but then tests must look it up on every run; extra moving parts for a rare problem.

## D5. Redis runs with `noeviction` and append-only persistence

- Why: BullMQ stores jobs in Redis. With an eviction policy, Redis could delete a
  pending expiry job under memory pressure and a hold would never be released.

## D6. Kysely for database access and migrations

- Chose: Kysely (typed SQL query builder) and its built-in migrator, with migrations as plain files run by a one-shot container before the API starts.
- Considered: TypeORM, Prisma.
- Why: correctness here lives in the exact SQL (conditional updates, row locks, transactions). Kysely shows that SQL as written and type-checks it. TypeORM hides it and invites `synchronize` (auto-changing tables), which the task forbids. With Prisma, the locking queries would mostly be raw SQL anyway, plus a code-generation step.
