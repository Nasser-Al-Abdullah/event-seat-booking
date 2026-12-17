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

## D7. Sold-out sections close their waitlist (background check after each confirm)

- Chose: after each confirm, a worker job checks the section. If all 100 seats are booked, its
  waiting entries become `cancelled` with `cancel_reason = 'sold_out'`.
- Considered: checking inside the confirm transaction. Rejected: two confirms that book the
  last two seats at the same moment each see the other's seat as still unbooked (it is not
  committed yet), so neither closes the waitlist. A job that runs after commit sees committed
  data; the job of whichever confirm commits last always sees the full picture.
- Only "all booked" counts as sold out: a held seat can still expire and come back.

## D8. The seat row records its owner (R1)

- Chose: `seats.hold_id` / `seats.booking_id`. Holding is a conditional
  `UPDATE seats ... WHERE hold_id IS NULL AND booking_id IS NULL`; fewer rows changed than
  requested means a conflict: roll back, answer 409. A column holds one value, so a seat cannot
  have two owners by construction.
- Considered: a claims table with a unique index (equally correct, more moving parts);
  lock-then-check in code (correct only if every code path remembers to lock).
- Seats in one request are locked in sorted order, so two overlapping requests cannot deadlock.
- `holds.seat_ids` keeps the record of what a hold covered; while active, `seats.hold_id` is the truth.

## D9. Rules live in the schema, not only in code

- One active hold per user (R2), one waiting entry per user per section and one offer per
  entry (R7) are unique indexes; "offered means it has an offer hold" and "cancelled means it
  has a reason" are check constraints. A bug in code then fails loudly instead of storing wrong data.
- Statuses are `text` with `CHECK` rather than Postgres enums: same safety, easier to change later.
- `expires_at` defaults to `now() + 10 minutes` in the database (R4: database clock).
- Waitlist order uses an identity column (`joined_seq`), not `created_at`: timestamps can tie.

## D10. Fixed event id, idempotent seed, one-shot migrate container

- The event id is fixed (`00000000-0000-4000-8000-000000000001`) so the page, tests and load
  script know it. The seed uses `ON CONFLICT DO NOTHING`, so restarts never duplicate or reset seats.
- The event time is stored as `timestamp '2027-06-20 20:00' AT TIME ZONE 'Asia/Amman'`: Postgres's
  timezone database does the conversion (17:00 UTC), no hard-coded offset.
- `migrate` runs migrations and seed, then exits; later services wait for it to complete.

## D11. TypeScript pinned to 5.9

- `npm install typescript` picked 7.0 (the new native compiler). NestJS depends on the older
  decorator metadata support, so we stay on the proven 5.x line.
