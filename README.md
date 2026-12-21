# Event Seat Booking Service

Hold, confirm and waitlist seats for one event, and stay correct when many people
try to grab the same seats at the same moment.

Why it is built this way: [DESIGN.md](DESIGN.md). Every decision: [docs/decisions.md](docs/decisions.md).
The whole AI session it was built in: [docs/ai-session](docs/ai-session/README.md).

The event id is fixed: `00000000-0000-4000-8000-000000000001`.

## Run it

```bash
docker compose up
```

| What | Where |
| --- | --- |
| Web page | http://localhost:3000 |
| API (2 instances behind nginx) | http://localhost:8080 |
| PostgreSQL | localhost:55432 (user/password/db: `booking`) |
| Redis | localhost:6380 |

If port 55432 or 6380 is already taken on your machine, create a `.env` file next to
`docker-compose.yml` with, for example, `POSTGRES_HOST_PORT=55433` and `REDIS_HOST_PORT=6381`,
then update `DATABASE_URL` / `REDIS_URL` to match. Ports 8080 and 3000 are fixed by the task.

### See the job queue (optional)

```bash
docker compose --profile tools up -d board
```

Opens Bull Board, a page showing waiting, delayed and failed jobs, at http://localhost:3001.
It is not part of the normal `docker compose up`. It has no login, so it only listens on your own machine.

## Tests and load script

With the stack running (`docker compose up`) and Node.js 20 or newer, from the repository root:

```bash
npm install
npm test
```

Tests talk to the real API on `localhost:8080` and to Postgres directly (no mocks). Each test file
**resets the data first** (all seats free, no holds, bookings or waitlist entries).
Each test prints a ✓ or ✗ line. T3 crashes a worker process on purpose; Docker restarts it.

| Proof | File in `tests/src` |
| --- | --- |
| T1: 200 users, one seat | `t1-same-seat.test.ts` |
| T2: confirm against expiry, 50 rounds | `t2-confirm-vs-expiry.test.ts` |
| T3: worker crash | `t3-worker-crash.test.ts` |
| T4: rate limit over both instances | `t4-rate-limit.test.ts` |
| T5: idempotency | `t5-idempotency.test.ts` |

Load script: 1,000 users arrive within a minute, each holds 1–4 random free seats and confirms.
It also **resets the data first**.

```bash
npm run load
```

There are only 500 seats, so most users fail by design. A run on a laptop (Windows 11, Docker Desktop):

| | 1,000 users in 60 s | 1,000 users in 2 s (`LOAD_SECONDS=2`) |
| --- | --- | --- |
| Seats booked | 500 | 499 |
| Double bookings | 0 | 0 |
| p95 latency | 7 ms | 2,351 ms |

`npm run load:viewers` keeps 1,000 pages open, each refreshing every 1.5 seconds. Same laptop: about 1,260 requests
per second, none failed, p95 of a refresh 452 ms, so a change shows within about 2 seconds.

## Using the page

Open http://localhost:3000 and type a name. To be two people at once, open a second window in private mode
(the name is remembered per browser). The language switch is at the top.

## Layout

```
apps/api     NestJS. One codebase, two entry points: the HTTP API and the background worker
apps/web     Next.js page
tests        Integration tests T1–T5, against the running docker compose stack
load         Load script (1,000 simulated users)
infra/nginx  Reverse proxy config for the 2 API instances
docs         Decision log, the raw log of AI mistakes, and the AI session transcript
```

## Assumptions

Full reasoning in [docs/decisions.md](docs/decisions.md).

- `GET /me` has fields beyond the task's list: `serverTime` (for the countdown), `cancelReason` and `offerHoldId`.
- The countdown on the page ends 2 seconds before the real deadline, so a last-second click still arrives in time.
  The server still allows exactly 10 minutes.
- The seat map is not mirrored in Arabic: it is a picture of the room.
- Seats in one hold may be in different rows and sections. Only waitlist offers try to keep seats together.
- The waitlist is per section, not per seat: whichever seats are released there are offered.
- A user may join a section's waitlist even while it still has free seats.
- When a waitlisted user's turn comes but they already have an active hold (R2), they are
  skipped this round and keep their place in line.
- "Fits the free seats in the section" counts all free seats in that section, not only the ones just released.
- When every seat in a section is booked, its waiting entries are cancelled with reason `sold_out`
  (bookings never come back, so waiting would be pointless).
- There is no limit on how many bookings one user can make; the task does not define one.
  In production there would be a per-user ticket limit.
- If a user is not on the page when their offer arrives, the offer simply expires after
  10 minutes (no emails; out of scope).

## What I skipped and why

- **Real login.** The task identifies users by `X-User-Id`, so anyone can claim any name. This must change before real use.
- **Payment.** Confirm books at once. With payment, a hold would need a "paying" state, so it cannot expire while the
  bank is answering.
- **Emails or messages for offers.** An offer is only visible on the page.
- **Metrics and alerts.** There are logs, health checks and a queue page. What I would measure is in DESIGN.md.
- **Automated tests of the web page.** It was checked by hand in a browser, in both languages and at phone size. The
  effort went into the concurrency proofs, where mistakes are hard to see.
- **Cleaning up old idempotency keys.** Keys older than 24 hours are ignored, but a row is only removed when its key is used again.
- **Several events.** The tables support them; the page and the seat map query assume the one seeded event.

## What I would do next

1. Real accounts, and a ticket limit per user.
2. Metrics and the alerts from DESIGN.md, starting with "oldest overdue hold".
3. Run the tests on every push (CI), and add browser tests for hold, confirm and offer.
4. Send the seat map per section, with only the changes. It is the first thing that breaks at scale.
5. A daily cleanup of old idempotency keys.

## Where the AI was wrong

This project was built with Claude Code: it wrote most of the code, and we discussed the options before each step. These are its
most instructive mistakes. All ten are in [docs/ai-mistakes.md](docs/ai-mistakes.md).

1. **It forgot its own locking rule.** Creating a hold locked seats in a fixed order to avoid deadlocks, but confirm did not.
   All 31 tests passed. It was found by writing down the lock order of every transaction before building the workers.
2. **A user could be blocked by their own dead hold.** With the workers down, an expired hold could not be confirmed but still stopped
   its owner from making a new one. It came to light when I asked what happens if the queue is down for five minutes.
3. **It stored repeated answers in a format that changes them.** `jsonb` reorders fields, while a repeated request must get
   the identical answer. Caught while writing the replay code, and fixed with a new migration.
4. **It blamed the wrong cause, twice.** `localhost` froze under load, and it blamed the number of connections. Its fix
   did not work, and checking which process owned the port showed the real cause: a Windows helper. Later it blamed old
   container addresses for 502 errors, until nginx's log showed otherwise.
5. **It treated green tests as proof.** 31 of 31 passed at the first attempt, which says little. Since then the rules behind
   the proofs T1–T5 were broken on purpose, to see each test fail.

What I take from it: ask "what if this part is down?", and check that a test *can* fail before trusting that it passes.
