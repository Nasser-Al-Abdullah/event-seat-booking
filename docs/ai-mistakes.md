# AI mistakes log

Raw notes for the README section "Where the AI was wrong". Each entry: what happened,
how it was caught, what fixed it.

1. **Picked a host port that was already in use.** Claude chose 5433 for Postgres to avoid
   clashes, without checking the machine. `docker compose up` failed: another local project's
   container already used 5433. Caught by the startup error; fixed by moving to 55432 and making
   ports overridable from `.env`.
2. **An edit script emptied `docker-compose.yml`.** Claude edited the file with a Python one-liner
   that opened it for writing and then crashed on a bad argument, leaving it empty. Caught because
   the next command (`docker compose config`) reported "empty compose file" and `git diff` showed
   46 lines deleted. Fixed by restoring from git and redoing the change with a proper edit tool.
   Lesson: commit often, so there is always a good version to go back to.
3. **Accepted the latest TypeScript without checking.** `npm install typescript` installed 7.0,
   which NestJS is not known to support. Caught by checking the installed version; pinned to 5.9.
