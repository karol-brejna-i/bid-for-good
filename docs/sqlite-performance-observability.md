# SQLite query performance and observability proposal

**Last updated:** 2026-12-19 16:25

**Status:** Proposed. No runtime, schema, or production configuration changes are included.

## What we can see today

The auction runs in one Node.js process using synchronous `node:sqlite`. SQLite calls block that process's event loop. The [database setup](../app/src/db/index.ts) uses WAL and a 5-second busy timeout; write transactions use `BEGIN IMMEDIATE`. A slow HTTP response can come from SQL execution, waiting for a write lock, or work outside SQLite.

SQLite has no built-in persistent slow-query log or query-history view. `sqlite_stat*` tables describe data distribution for the query planner, and the WAL is for transactions and recovery, not profiling. Neither can tell us which query was slow yesterday. The [load check](../app/scripts/load-check.ts) measures bid HTTP p50/p99, projector update delay, and bid correctness under load. It doesn't attribute the time to individual statements.

## 1. Measure the main paths first

Start with opt-in diagnostics in the existing process. Use monotonic wall-clock time (`performance.now()`) and send structured summaries to the existing Docker logs. No new dependency, metrics endpoint, database table, or external service is needed.

| Layer | What to measure | Why |
| --- | --- | --- |
| HTTP | Duration to response completion, count, and status class by method and matched route template. Count aborted requests separately. Start with bids, lot reads, projector polls, and organizer logins. | Shows what callers experience and separates quick `304` responses, expected bid conflicts, and server failures. Use explicit `304` and `409` counters within their status classes. |
| SQLite statements | Duration around prepare and execution where a statement is prepared per call. For reused statements, time execution and record preparation separately if needed. Start with named operations such as `lots.list`, `lots.get`, `bids.insert`, and `admin.logins.list`. | Finds both slow individual calls and fast calls that consume a lot of time in aggregate. The measurement includes driver work such as row materialization; it is not pure SQLite CPU time. |
| Write transactions | Time the `BEGIN IMMEDIATE` call, the interval from successful begin through commit or rollback, and commit/rollback separately. Count `SQLITE_BUSY` and `SQLITE_LOCKED` separately for the calls that report them. Record time even when a call fails; preserve the original error and transaction behavior. | A slow begin suggests contention acquiring the lock; a long transaction after begin points to work while the lock is held. Time only the outer transaction when helpers nest. |

Use fixed operation names and route templates, not raw URLs or SQL. Emit one summary per minute for active operations with count, total and maximum duration, and approximate p50/p95/p99 from fixed histogram buckets. Rank by both total time and tail latency, and include sample counts so a low-volume percentile isn't mistaken for a trend. Keep HTTP, transaction, and query timings separate: they overlap and must not be added together.

For investigation, start with slow-event thresholds of **25 ms** per database call and **250 ms** per HTTP request. These are logging thresholds, not service targets. Cap individual slow events (for example, ten per minute per process), report the suppressed count, and continue aggregating all observations. Log only allowlisted operation names, durations, outcome/status, and classified SQLite result codes. Don't log SQL text or bindings, raw paths or query strings, payloads, employee identifiers, bid amounts, emails, tokens, or exception text. Keep logs operator-only and confirm rotation and retention before enabling the feature on the host. Do not send per-query alerts to Telegram.

## 2. Tune only what measurements justify

| Candidate | What to check before changing it |
| --- | --- |
| [Lot reads and bid placement](../app/src/domain/lots.ts) | Inspect the full lot query, which looks up the top bid and counts bids per lot. The isolated highest-bid lookup already uses the `bids_lot_amount` covering index on the app schema. Test the complete query with typical and heavily bid lots before changing it. If bid placement is spending time on repeated lot reads, measure which work is necessary inside the [bid transaction](../app/src/domain/bids.ts); preserve idempotency, minimum-price validation, and atomicity. |
| [Projector polling](../app/src/api/event.ts) | The handler reads SQLite and builds the payload before evaluating the ETag, so a `304` still does server work. Check total time across polls. Only if it matters, consider a cheaper validator that still changes when any displayed data changes, including auction phase, selected lot, bids and results. Do not serve stale auction state. |
| [Organizer logins report](../app/src/api/admin.ts) | The query joins login requests to audit entries and users, sorts newest first, and returns up to 5,000 rows. Separate SQL time from mapping, JSON serialization, and browser rendering. Test a `created_at`-leading index if the plan shows an expensive sort. Consider server-side pagination only if the result volume is the bottleneck and, if adopted, preserve filtering and sorting across the full report. |
| [Scheduled close and handoff](../app/src/domain/window.ts) | Measure lock acquisition and how long the handoff transaction holds the lock under concurrent bids. If acquisition is slow, check for overlapping writers before changing SQL or the timeout. Reduce only work not needed under the lock. The cutoff and snapshot must remain atomic. |

For an identified query, use a representative synthetic database or an authorized, protected backup made with the [existing online backup procedure](deployment.md). Do not copy just the main file from a running WAL database. Start with:

```sh
sqlite3 -readonly /path/to/auction-backup.db
```

```sql
.timer on
EXPLAIN QUERY PLAN
SELECT id FROM bids WHERE lot_id = 1 ORDER BY amount_grosz DESC LIMIT 1;
SELECT id FROM bids WHERE lot_id = 1 ORDER BY amount_grosz DESC LIMIT 1;
```

`EXPLAIN QUERY PLAN` reports access paths, not timings. Look for large-table scans, repeated work, and temporary sorts, but don't treat every scan as a problem. Repeat the real read with representative parameters; CLI timing is a diagnostic aid, not a substitute for in-app timing under load. Use a disposable writable copy to compare candidate indexes or rewrites, including their effect on bid writes. Don't run ad hoc index changes, planner maintenance, or WAL checkpoint commands on the live database during bidding.

## 3. Validate, roll out, and know when to stop

1. **Establish a baseline.** On a disposable dev instance with synthetic accounts, run `npm run load-check` on fresh, equivalent data between runs. Keep the environment and workload comparable, warm up, and repeat at least three times per configuration. Add a mixed run with concurrent bidding and projector polling, a scheduled close, and a populated organizer logins report: the stock load check exercises the bid burst and projector in separate phases. Record the build, row counts, throughput, route and statement latency, lock acquisition time, and busy errors. Never point the load check or reset scripts at production.
2. **Verify the instrumentation.** Compare diagnostics off and on. As initial guardrails, median run throughput should fall by no more than **5%** and median run bid HTTP p99 should rise by no more than **5% or 5 ms, whichever is larger**. Confirm that statement success and failure are timed, nesting doesn't double-count transactions, and a competing writer in a disposable test makes the begin timer or busy counter reflect contention. Check the log output for sensitive values and enforce the emission cap. Existing bid acceptance, idempotency, cutoff snapshots, and projector behavior must not change.
3. **Enable outside a live event window.** Keep diagnostics off by default. After validation, enable them for a rehearsal or a short operational window, verify a summary in the container logs, and disable via configuration and restart if overhead or log volume is unacceptable. Keep current health and alerting unchanged. If HTTP is slow but measured database work is small, compare proxy and application timings and inspect event-loop delay before blaming SQLite.
4. **Optimize one measured bottleneck at a time.** Repeat the same workload before and after each change. Keep an optimization only if its targeted p95 or total database time improves repeatably without worsening bid tail latency, write contention, or correctness. If the evidence supports an index, ship it separately as a numbered migration. If no database operation explains the slow path, stop tuning SQLite. A new metrics stack or replacing SQLite is out of scope.
