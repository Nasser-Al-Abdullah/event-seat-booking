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
4. **Stored idempotent responses as `jsonb`.** In step 2 Claude made `response_body` a `jsonb` column,
   although R9 requires replays to be identical. `jsonb` re-orders object keys, so a replay could
   differ byte for byte. Caught while writing the replay code in step 3; fixed with migration 0002
   (`json` keeps the exact text). Left 0001 untouched, since databases that ran it would never re-run an edit.
5. **First test run passed 31/31; that alone proved little.** To check the tests can fail, the R2
   index was dropped on purpose: the R2 test failed as it should. Restoring the index then failed,
   because during those seconds the test run had created duplicate active holds. A live
   demonstration of why the rule belongs in the database.
6. **`confirm` could deadlock with a competing hold.** Claude wrote sorted seat locking in `create`, and a
   comment explaining why, but left `confirm` updating its seats in no fixed order. All 31 tests passed.
   Found by writing down the lock order of every transaction before building the worker (by reasoning;
   it was never seen happening). Fixed by locking in the same order there too.
7. **Shutdown in the wrong order.** The first worker draft closed its database connections before finishing the
   jobs in progress, because Nest runs `onModuleDestroy` before `onApplicationShutdown`. Caught on
   re-reading, before it ran.
8. **Wrong first explanation of a hanging `localhost`.** A burst of 1,000 users made the load script fail. Claude
   blamed the number of connections and capped them in the script. It still failed, before sending any load.
   Looking at which process owned the port showed the real cause: the WSL relay on IPv6 `localhost`. Fixed by
   publishing ports on 127.0.0.1; the cap was removed again. Lesson: test the explanation, not just the fix.
9. **A user could be blocked by their own dead hold.** With the workers down, an overdue hold could not be confirmed
   but still caused `ACTIVE_HOLD_EXISTS`. Found when Nasser asked what happens if the queue is down for 5 minutes.
10. **Blamed the wrong cause for 502 answers, and committed before the tests were green.** After recreating the APIs, 46
   of 49 tests got 502. Claude assumed nginx had outdated container addresses; its log showed the addresses were unchanged
   and nginx was skipping both instances for 10 seconds after one refused connection. Fixed with a 2-second
   `fail_timeout` and reproduced before and after. The red commit was fixed by the next one, not hidden.
