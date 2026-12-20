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

## D12. API structure: NestJS feature modules, hand-written validation

- One module per area (events, holds, waitlist, me, health) plus a global `CoreModule` for the
  database, Redis, idempotency and the rate limiter.
- Request bodies are validated by small functions, not class-validator: the bodies are tiny and
  every error must use our own `{ error: { code, message } }` format with `INVALID_REQUEST`.
- `GET /health` does not need `X-User-Id`: Docker and nginx call it, not users.

## D13. Creating a hold: claim the hold row, lock seats in order, then write

1. Insert the hold row. The R2 unique index answers `ACTIVE_HOLD_EXISTS` if the user already has one.
2. `SELECT ... FOR UPDATE` the requested seats, **sorted**. Overlapping requests queue instead of deadlocking.
3. Any seat taken: throw, which rolls back the hold row too (R3, all or nothing).
4. `UPDATE seats SET hold_id ... WHERE hold_id IS NULL AND booking_id IS NULL`, and check the row
   count. The guard repeats the check, so a code bug can never overwrite an owner.
- Time checks in confirm use `clock_timestamp()` (the real time now), not `now()` (the time the
  transaction started, which is earlier if the statement waited for a lock).

## D14. Idempotency: answer and work commit together

- The key row is claimed first (`INSERT ... ON CONFLICT DO NOTHING`); a concurrent duplicate waits
  on the primary key, then replays the saved answer. Two copies never both do the work.
- The work runs in a `SAVEPOINT`. A business error (409 etc.) is undone but saved as the answer and
  replayed; an unexpected 5xx rolls everything back so the client can retry.
- Stored as `json`, not `jsonb` (migration 0002): `jsonb` reorders keys, and R9 wants identical replays.
- The rate limit is checked before idempotency, so replays count toward the 10 per minute.

## D15. Rate limit: sliding-window log in Redis, one Lua script

- A sorted set per user holds the times of accepted requests in the last 60 seconds. Atomic in Redis,
  shared by both API instances, using Redis's own clock (`TIME`).
- Rejected: a counter per clock minute. It resets on the minute, so 20 requests in 2 seconds can pass
  across a boundary, and T4 could fail depending on when it runs.
- Rejected requests are not recorded, so waiting out `Retry-After` always works.
- If Redis is down, hold requests fail (500) rather than skipping the limit.

## D16. Cancel does not free seats directly

- Cancel marks the hold `cancelled`; its seats keep pointing at it until the release worker
  hands them to the waitlist or back on sale **in one transaction**. If cancel freed them itself, a
  direct hold could grab them before the waitlist (breaking R7's "first to people on the waitlist").
- Cost: for a few milliseconds the seats still show as held. "Released at once" (R6) holds in practice.
- An active hold past its expiry can still be cancelled: the outcome (seats released) is the same.

## D17. Two API instances behind nginx

- Round robin. nginx does not retry POSTs on the other instance, so the proxy can never run a hold twice.
- Each response carries `X-Instance` so tests can prove both instances served requests.
- CORS is on: the page (port 3000) and the API (port 8080) are different origins.

## D18. Tests run against the real stack and reset the data

- `npm test` talks to `localhost:8080` and reads/writes Postgres directly to set up and verify.
- Each test file starts by resetting all seats to free and deleting holds, bookings and waitlist entries.
- Each test uses fresh user ids, so rate limits and "one active hold" never leak between tests.

## D19. One queue, three job types

- `end-hold` (delayed until the deadline, or immediately after a cancel), `check-sold-out` (after each
  confirm), `sweep` (every 10 seconds). Both worker processes take jobs from the same queue.
- Hold requests are **not** queued: the user needs an answer now, and Postgres row locks already
  make competing requests take turns.
- A job is only a reminder. The worker reads the truth from Postgres, so a late, early or duplicate
  job does no harm. An early one (clock difference) is put back for the remaining time.

## D20. Lost jobs: a sweeper, not an outbox table

- Postgres and Redis cannot commit together, so a crash between COMMIT and adding the job loses the job.
- An outbox table (save the job in the same transaction, relay it to Redis) also solves this, but adds a
  table and a relay process. Our unfinished work can already be derived from the tables: overdue active
  holds, ended holds that still own seats, sold-out sections with people waiting.
- Cost: after such a crash the work is up to about 10 seconds late. Confirm still checks the deadline itself.

## D21. Ending a hold is one transaction

- Expire the hold, create the offers, move the seats: all in one transaction. A crash before COMMIT undoes
  everything and the retry starts from the beginning; a run after COMMIT finds no seats attached and stops.
- One advisory lock per section, so one worker at a time decides who gets its seats. It lasts
  milliseconds, never while a user thinks about an offer, and people holding or confirming never take it.
- Order inside: offers (hold rows) first, seat locks second, the same order as creating a hold. The other way
  round, a waiting user who clicks Hold at that moment could deadlock with the worker.
- If a free seat was taken between planning and locking, the transaction is rolled back and planned again.
- Two workers in different sections offering to the same users can still deadlock. Postgres stops one,
  which is retried.

## D22. Who gets an offer

- Join order. Anyone who does not fit, or has an active hold, is skipped and keeps their place. Then we
  continue down the line with the seats that are left.
- Seats: the smallest block of adjacent seats in one row that fits; otherwise the first free ones.

## D23. Crashing and failing jobs

- A dead worker's claim on a job ends after 10 seconds, then the other worker takes it over.
- A job that keeps failing is tried 5 times with growing pauses, then logged as `GAVE UP`. No lock is held
  between tries. Its seats stay off sale until a later sweep succeeds: unsold is recoverable, sold twice is not.
- T3 uses a real `process.exit`, not an exception, triggered by a one-time Redis key. Compose turns this on
  with `ALLOW_FAULT_INJECTION` so the proof runs with plain `npm test`; production must not set it.

## D24. Bull Board as an optional tool

- BullMQ has no web page of its own. Bull Board shows its jobs, which helps while learning and debugging.
- Behind the compose profile `tools`, so the normal `docker compose up` is unchanged. It can delete and retry
  jobs and has no login, so it is published on 127.0.0.1 only. In production it would need authentication.

## D25. The proofs (T1–T5) and the load script

- T2 sends the confirm from 30 ms before to 30 ms after the deadline while a worker is told to end the hold, and
  requires both outcomes to appear in the 50 rounds. If one side always won, nothing was raced.
- T4: "accepted" means "passed the limiter". One user can have one active hold, so of the 10 accepted
  one gets 201 and nine get `ACTIVE_HOLD_EXISTS`.
- Each proof was checked by breaking the rule it protects and seeing it fail.
- The load script does not retry. It counts double bookings from the `bookings` rows: the `seats` table has one
  owner per seat, so it could never show a double. It also compares what users were told with the database.

## D26. Ports are published on 127.0.0.1 only

- On Windows, WSL adds its own relay for published ports on the IPv6 `localhost`. Under 1,000 simultaneous
  connections it hung and stayed hung, while the containers were healthy. Publishing on 127.0.0.1 avoids the relay.
- It also keeps Postgres and Redis (simple or no password) off the local network.

## D27. An overdue hold does not block its owner

- If workers are behind, a hold past its deadline is still `active` in the table, and R2's index would refuse a new one.
  Creating a hold therefore first marks the user's own overdue hold `expired`. Its seats are still released by the worker.

## D28. The page polls; it does not use WebSockets

- Seat map and `/me` every 1.5 seconds, paused while the tab is hidden. Meets "within 2 seconds", works with any API
  instance, and recovers by itself after a lost connection.
- Measured with 1,000 open pages: about 1,260 requests per second, none failed, p95 452 ms. This is near the limit of
  "2 seconds" on one laptop. With many more viewers: seat map from a CDN, personal updates pushed (SSE), a waiting room.
- Callers who ask for the seat map at the same moment share one database query (`common/shared-query.ts`). Each gets a
  query that started after they asked, so nobody sees an old map. A cache with a lifetime would show a user their own
  new hold too late.

## D29. The countdown is a display, the database decides

- `/me` returns the database's time. The page corrects for a wrong clock on the user's computer.
- It ends 2 seconds early, so nobody clicks a button that is about to fail. A longer deadline on the server would
  break "exactly 10 minutes" (R4); trusting the time a client says it clicked would let anyone cheat.

## D30. Web page details

- One `Idempotency-Key` per click on Hold and Confirm, reused when no answer arrived.
- Answers to polls sent before the user's last action are thrown away; they could show a hold that was just confirmed.
- Names in any script work: headers carry bytes, so the page sends UTF-8 and the API decodes it.
- No UI or translation library: one page, two languages, one text file.

## D31. nginx forgives a failed instance after 2 seconds

- Default: one refused connection and nginx skips that instance for 10 seconds. With both restarting, that meant 502 for
  everyone long after they were back. Now 2 seconds. Stopping one instance caused no failed request in a 20-request check.
