# Charity auction app: architecture

**Last updated:** 2026-12-19 16:25

This app runs charity auctions: online pre-bidding, an optional handoff to an in-person round, recorded outcomes, settlement and reports. For the endpoints see [api.md](api.md). For running an event see [organizer-runbook.md](organizer-runbook.md).

## Stack

| Concern | Choice | Why |
| --- | --- | --- |
| Runtime | Node.js 24, TypeScript with native type stripping (no build step); `tsc --noEmit` for type checks | One process, nothing to compile on the host |
| HTTP | `node:http` with a small router (`src/http/kit.ts`) | Few routes; no framework dependency |
| Database | SQLite through the built-in `node:sqlite` (WAL, `synchronous=NORMAL`, `foreign_keys=ON`) | One file, transactional, zero native dependencies |
| Migrations | Numbered SQL files in `src/db/migrations/`, recorded in `schema_migrations`, applied at start-up | Versioned and repeatable |
| Front end | Vanilla ES modules and CSS design tokens in `public/` | No browser build step |
| Images | `ImageStorage` interface (`src/storage`); local disk implementation | Can be swapped for blob storage |
| Mail | `outbox` (dev: in memory, `/dev/outbox`, `data/mail/outbox.log`) or `smtp` (nodemailer) | No real email in development |
| QR | `qrcode` npm package, SVG rendered by the server | Print-quality codes |
| Tests | `node:test` (unit and API, real HTTP server), Playwright (end-to-end) | |

Dependencies: `qrcode` and `nodemailer` at runtime; Playwright and TypeScript for development only.

### Data layer and a later move to Postgres

SQL is used by the domain, auth, API, mail and database modules. Multi-step operations that need atomicity, such as bid placement, use `tx()` with `BEGIN IMMEDIATE`. To move to Postgres:

1. Swap `node:sqlite` for a pg client.
2. Turn `tx()` into `BEGIN … COMMIT` with `SELECT … FOR UPDATE` on the lot row when bidding.
3. Port the migrations. The SQL is plain apart from `ON CONFLICT`, which Postgres also supports.

## Core rules and where they live

| Rule | Code |
| --- | --- |
| Bidding window state machine: `scheduled → paused → scheduled` is reversible; `→ closed` is final. The effective phase is `before_open`, `open`, `paused` or `closed`, and it is computed per lot channel (see "Per-lot close") | `src/domain/window.ts` |
| Bid acceptance runs in one immediate transaction. It checks the idempotency key (same key and same amount replays; a different amount gives 409), the phase at server time, that the lot is confirmed and has no result, and the minimum (the opening price, or high + increment). The `UNIQUE(lot_id, amount_grosz)` index guards the minimum as defence in depth | `src/domain/bids.ts` |
| The cutoff snapshot freezes a confirmed lot's canteen start amount (high bid, or opening price) in `handoff` inside the close transaction. It is scoped: the canteen close snapshots canteen lots, the final close everything left. Changes to the lineup never touch it | `src/domain/lots.ts` (`snapshotHandoff`), `src/domain/window.ts` |
| Results need the lot's own close to have passed (`lotPhase` is `closed`) and a corporate-email winner. The pledge must be at least the handoff amount, or equal to it for source `online`. A start amount that differs from the snapshot needs a reconciliation note. A correction needs its version and a note, and is blocked once payment is verified. An identical retry is a no-op | `src/domain/results.ts` |
| Settlement: `pending → verified` needs evidence; `verified → handed_over` records the kind and a note. Handover needs verification | `src/domain/results.ts` |
| Payload allowlists: participant, projector and print payloads never carry donor or bidder identity. The organizer-only voucher payload carries donor and winner names, never emails | `src/api/serialize.ts`, `src/api/event.ts` |

Bids are ordered by server timestamps and row ids. Client clocks are never used.

### Per-lot close (window, phase, channel)

Migration `004_lot_channel.sql` adds `lots.channel` (`online` or `canteen`, default `online`) and sets `canteen` for existing `stage` lots. The existing `lots.mode` (`stage`, `paper`) is untouched, because its `CHECK` constraint cannot be relaxed in SQLite without rebuilding the table, so "online-only" is a separate column rather than a third mode. The API exposes `mode = 'online'` for online-only lots and the stage/paper mode otherwise. Moving a lot out of the canteen (`setChannel` in `src/domain/lots.ts`) sets `mode = 'paper'` and clears `stage_order`; moving it back leaves it on paper.

- **Two cutoffs.** `canteen_closes_at` (config `ONLINE_CANTEEN_CLOSES_AT`) closes canteen lots. `closes_at` (`ONLINE_CLOSES_AT`) closes online-only lots. Validation: `opensAt < canteenClosesAt <= closesAt`. Moving only `closesAt` before the canteen close pulls the canteen close along, so one-field clients keep working. The canteen field cannot change once the canteen has closed.
- **Per-lot phase.** `phaseOf(settings, now, channel)` and `lotPhase(lot, settings)` compute the phase of a channel from the pause state, the clock and the two close markers. Bids and results use `lotPhase`. Pause and resume are global.
- **Auction-wide `phase`.** `phase` in the API is the online-only channel's phase (it closes last), and `canteenPhase` is the canteen's. A final close (`scope: 'all'`) also closes the canteen if it is still open.
- **Manual close.** `POST` close takes `scope`: `canteen` (final for canteen lots; online-only lots continue; `409 canteen_already_closed` if repeated) or `all` (default, final). Scheduled closes are recorded by `materializeScheduledClose` the first time the clock is past them.
- **Scoped snapshot.** `snapshotHandoff(db, at, scope)` freezes only canteen lots for `canteen`; the audit entries are `window.canteen_closed` and the window close, with the lots snapshotted.
- **Exposure.** Handoff list, lineup, projector, print and the canteen CSV filter to canteen lots. The organizer-only `snapshot.json` contains all confirmed lots across both channels and includes each lot's online leader when there is one.
- **Results.** Open per lot after its own close. `POST /api/admin/results/online-winners` records each closed online-only lot with a leader as sold, source `online`, at the handoff amount; it is idempotent and audited as `results.online_winners_recorded`. Lots without bids are reported in `noBids` and need a manual unsold result.
- **Errors.** `lot_online_only`, `canteen_closed`, `lot_closed`, `canteen_close_after_online_close`, `invalid_scope`, `invalid_channel`. Tests: `test/api/b5-per-lot-close.test.ts`.

## Identity and sessions

- **Email link and code.** The flow is in `src/auth/email-login.ts`. Only `local@<ALLOWED_EMAIL_DOMAIN>` passes, matched exactly after lowercasing. Subdomains, look-alike suffixes, trailing dots, non-ASCII characters and quoted local parts are rejected.
- **Cross-device sign-in.** The requesting browser gets an HttpOnly cookie with the request id and a poll secret. Opening the link shows a confirmation page, and only a POST approves it, so mail scanners that prefetch links cannot use it. The confirming device signs in. The original device claims its own session once by polling, then returns to the stored `returnTo` (for example `/#lot/02`). The single-use 6-digit code defaults to 5 attempts and a 30-minute lifetime (`LOGIN_CODE_MAX_ATTEMPTS`, `LOGIN_TTL_MINUTES`). Requests are limited per email address.
- **Risk accepted.** Someone who triggers a sign-in for a colleague's address gets a session only if that colleague confirms the link. The confirmation page warns when the request came from another device.
- **Sessions** are random 256-bit tokens, stored hashed (SHA-256) with a per-session CSRF token. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` when `COOKIE_SECURE` is enabled (defaults to true for an HTTPS public URL). Mutations validate `Origin` if present and require `x-csrf-token` when a session exists. Non-empty structured bodies must be JSON objects; uploads use raw image bytes.
- **Organizer password.** Optional `ORGANIZER_PASSWORD` allows an existing or configured bootstrap organizer to sign in without email. Failures are throttled per app process.
- **Entra ID / OIDC.** `src/auth/oidc.ts` implements the authorization code flow with PKCE and a nonce, and verifies the RS256 ID token against the provider's JWKS. It is off unless `OIDC_ENABLED=true` and the issuer, client and secret are set. `/api/config/public` reports its status as `not_configured`, `configured` or `verified`; `verified` means a sign-in has succeeded. Verify it against the intended tenant before relying on it.
- **Roles.** Every signed-in employee can bid during an open window. `organizer` and `owner` (system owner) are explicit grants. `BOOTSTRAP_ORGANIZERS` grants both to the configured emails when they sign in. Owner revocation cannot leave fewer than two owners. Owners choose which organizers are visible to signed-in users as event contacts.

## Audit

`audit_log` (actor, action, entity, entity id, JSON data, server time) records:

- sign-in requests, confirmations and failed codes
- user creation, role changes and organizer contact changes
- lot creation, edits (the before values of changed fields) and status changes
- lineup changes
- bidding-window schedule, pause, resume and close, with the number of lots snapshotted
- every accepted bid (amount and previous high)
- result records and corrections (before and after), participation records and removals
- payment verification and its undo, and handovers
- projector changes and exports
- the first issue of each lot's voucher code
- thank-you mail send outcomes and saved or cleared overrides

Organizers can read it at `GET /api/admin/audit`. Normal operation does not purge the audit trail, but an activity reset clears it, including the guarded production reset.

## Retention

No automatic purge is built in. Agree retention with the applicable records policy before running an event. After settlement, handover and volunteer reporting:

1. Export `results.csv`, `people.csv` and `snapshot.json`, and store them where the organizers' records policy says.
2. Take a final backup (below) and keep it only as long as the policy allows.
3. Delete the database file and `data/uploads`, or run `npm run reset` on non-production copies.

Personal data held: employee email, name and optional employee ID; bids; in-person participation; results; settlement evidence notes; donor name, email and notes; session and sign-in request records. Session and login-request rows can be purged at any time.

## Backup and restore

- **Backup.** `npm run backup` uses the online SQLite backup API, which is safe while the server runs. It writes `data/backups/auction-YYYYMMDD-HHMMSS.db` and runs an integrity check. Run it before opening bidding, right after the close, and after results are entered. Copy the files and `data/uploads/` off the host.
- **Restore.** Follow [backup and restore](deployment.md#back-up-and-restore). For a local copy, stop the server before swapping the database; migrations run at startup.
- **Offline fallback.** The handoff CSV, the snapshot JSON and the printed A4 sheets let the canteen run without the app (see the runbook).

## Alerting

Two independent parts.

- **In-app alerter.** Sends Telegram messages (`[label] text`; falls back to the console log when Telegram is not configured). Delivery never blocks a request and never throws.
- **External monitoring.** The optional health probe calls `/api/health` and pings `auction-public`; the optional backup job pings `auction-backup`. Missing pings can alert even when the app or its host is down.

| Key | Severity | When |
| --- | --- | --- |
| `app.started` | info | Every start (environment, mail kind, Telegram on/off, and the build version, e.g. `version=v0.1.0 · 3e6933a8eb6a`, `git-3e6933a8eb6a`, or `unknown` for a local run without Git; see [versioning.md](versioning.md)). Several within a few minutes mean a crash loop |
| `process.crash` | critical | Uncaught exception or unhandled rejection; the process exits and Docker restarts it |
| `server.error` | critical (throttled, 10 min) | An unexpected 500: `METHOD path: ErrorName: first line` |
| `ticker.error` | critical | The 1-second scheduled-close ticker threw |
| `window.closed` | info | A scheduled close was recorded (canteen lots or the whole auction) |
| `auth.login_email` | info (silent) | A sign-in email was delivered. The text says only whether the address had no account yet (new user) or not; the address is never sent. Who it was is in the organizer **Logins** report (`GET /api/admin/logins`) |
| `mail.failover` | warning | The primary mail provider refused and the fallback delivered |
| `mail.unavailable` | critical | Every provider failed: sign-ins are failing |
| `mail.quota80` | warning | A provider crossed 80 % of its daily limit |
| `mail.quota100` | warning with a fallback, otherwise critical | The primary crossed its configured daily threshold. With a fallback, subsequent sends skip the primary; without one, the app still tries the primary and the provider may refuse |
| health `ticker_stale` | none | `/api/health` returns 503 when the ticker has not run for 15 s, so an external probe can alert |

**No personal data in alerts.** Every text passes `scrub()`: no email addresses, sign-in codes, tokens or other personal data. Alerts name the event and the route, never the user.

## Deployment

See [deployment.md](deployment.md) for container setup, event configuration, backups and rollback, and [versioning.md](versioning.md) for build identity and releases. The app needs a persistent writable `DATA_DIR` and must run as a **single instance**: SQLite cannot be shared across a scale-out or slot swap.

- **Container.** The `Dockerfile` in `app/` works on any single-container host with a volume mounted at `/data`.
- **Production config.** In production the app refuses to start with `DEV_TOOLS` on or the outbox mail transport.

Before each event, verify real-device sign-in, public URLs and QR targets, mail delivery, projector legibility, printed sheets, and any configured transfer instructions. Agree retention and rehearse a restore.
