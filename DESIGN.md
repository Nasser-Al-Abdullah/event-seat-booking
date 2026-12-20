# Design

Every decision, with its alternatives, is in [docs/decisions.md](docs/decisions.md). This is the short version.

```
browser ──> nginx ──> API x2 ──> Postgres   the truth: seats, holds, bookings, waitlist
                        │            ▲
                        └──> Redis ──> workers x2
                             job queue and rate limit, never the truth
```

## 1. How double booking is prevented, and why this way

**Each seat is one row, and the row itself names its owner** (`hold_id` or `booking_id`). A column holds one value, so
two owners cannot be stored. A check constraint forbids having both.

To hold seats, one transaction:

1. inserts the hold (a unique index allows one active hold per user),
2. locks the requested seat rows with `SELECT ... FOR UPDATE`, always in the same order, so requests queue instead of deadlocking,
3. refuses everything if any seat is taken, otherwise writes the owner, only where the seat is still empty.

**Confirm against expiry.** Both change the same hold row, and only while its status is `active`. Confirm also needs
`expires_at > now`, and expiry the opposite. The time is always the database's clock. The second one to reach the row
finds it already settled and changes nothing.

**Workers.** The queue delivers a job *at least* once, so the database makes its effect happen *exactly* once. Ending a hold,
offering its seats to the waitlist and moving them is one transaction. After a crash everything is undone and the job runs
again from the start. If it had already finished, no seats are attached to the hold and nothing happens. Lost jobs are found
by a sweep every 10 seconds that reads unfinished work from Postgres.

**Why this way:** the rules hold whatever the application does. A bug, a second API instance or a slow worker can cause
an error or a delay, but not a seat with two owners. Tests T1–T5 check it, including a worker killed half-way.

## 2. What breaks first with 50,000 seats and 200,000 users

**First: sending the seat map.** The map is 35 KB for 500 seats, so about 3.5 MB for 50,000. With 200,000 pages asking
every 1.5 seconds that is 133,000 maps, or over 400 GB, per second. On a laptop, 1,000 pages with the small map
were already close to our 2-second limit.

- Send one section at a time, and only what changed since the last answer.
- The map is the same for everyone, so build it once per second and serve it from a CDN. "Mine" comes from `/me`.
- Push personal news (an offer, an expiry) over Server-Sent Events instead of polling `/me`.
- A waiting room that lets in a few thousand people at a time.

**Second: Postgres connections and writes when sales open.** Each instance has 20 connections, and requests for popular seats
wait on each other while holding one. Fixes: PgBouncer, more API instances, a short `lock_timeout` with a clear
answer, and refusing obviously taken seats from the cached map before opening a transaction.

**Third: the waitlist.** Releases in one section run one at a time, and each reads the whole section and its line. With
10,000 seats per section, use smaller zones and read only the front of the line. Positions in `/me` would need
to be cached.

**The booking rule itself does not change.** It locks only the requested seats.

## 3. What I would monitor

Today there are health checks, logs and a page for the job queue. Metrics and alerts are not built.

**Wake someone up:**

| Signal | Why |
| --- | --- |
| Any seat in two bookings (a query every minute) | Must always be 0. The one promise we cannot break |
| Oldest overdue hold is more than 60 seconds late | Workers or Redis are down, and seats are stuck off sale |
| More than 1% of requests answer 5xx for 5 minutes | Users cannot book |
| Postgres or Redis unreachable | Without Redis no new holds; without Postgres nothing works |

**Look at it during the day:** jobs logged as `GAVE UP`, p95 of hold and confirm, time spent waiting for a database
connection or lock, queue length, and Redis memory.

The overdue-hold signal is the most useful. It measures the result users feel, whatever the cause.

## 4. An approach I rejected: locking seats in Redis

A common design takes a Redis lock per seat that expires after 10 minutes by itself. It is fast and needs no expiry worker.
I rejected it because the truth would live in two places:

- A lock can expire while Postgres is still saving the booking, and someone else then takes the seat.
- If Redis restarts or fails over, recent locks can be lost, and held seats look free.
- Holding several seats all-or-nothing, with one hold per user, needs extra scripts for what one transaction already gives.
- An expired key disappears silently, but we must offer those seats to the waitlist.

Its advantage is speed on very popular seats. If measurements showed we need that, I would put Redis *in front* as a
filter that refuses early, and keep the decision in Postgres.
