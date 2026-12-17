# Event Seat Booking Service

Hold, confirm and waitlist seats for one event, and stay correct when many people
try to grab the same seats at the same moment.

> Status: foundation only (data stores in Docker). Sections marked _TODO_ are filled in as the work lands.

## Run it

```bash
docker compose up
```

| What | Where |
| --- | --- |
| Web page | http://localhost:3000 _(TODO)_ |
| API (2 instances behind nginx) | http://localhost:8080 _(TODO)_ |
| PostgreSQL | localhost:55432 (user/password/db: `booking`) |
| Redis | localhost:6380 |

If port 55432 or 6380 is already taken on your machine, create a `.env` file next to
`docker-compose.yml` with, for example, `POSTGRES_HOST_PORT=55433` and `REDIS_HOST_PORT=6381`,
then update `DATABASE_URL` / `REDIS_URL` to match. Ports 8080 and 3000 are fixed by the task.

## Tests and load script

_TODO_: `npm test`, `npm run load`.

## Layout

```
apps/api     NestJS. One codebase, two entry points: the HTTP API and the background worker
apps/web     Next.js page
tests        Integration tests T1–T5, against the running docker compose stack
load         Load script (1,000 simulated users)
infra/nginx  Reverse proxy config for the 2 API instances
docs         Decision log
```

## Assumptions

_TODO_ (collected in [docs/decisions.md](docs/decisions.md) as we go).

## What I skipped and why

_TODO_

## What I would do next

_TODO_

## Where the AI was wrong

_TODO_: specific mistakes, and how each was caught.
