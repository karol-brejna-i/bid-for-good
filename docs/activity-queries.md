# Activity queries (pre-update check)

**Last updated:** 2026-12-19 16:25

SQLite queries that answer: is anybody on the site right now, when was the last bid, and is it a quiet moment to update the service.

The app doesn't record when a user last made a request; there's no `last_seen` column. So "logged in" means the user holds a session that is still valid. Sessions last 72h by default (`SESSION_TTL_HOURS`). That makes `last_login_at`, bids and `audit_log` better signs of activity.

Timestamps are stored as ISO strings with a `Z` suffix, so the queries compare against `strftime('%Y-%m-%dT%H:%M:%fZ','now')` rather than `datetime('now')`.

The script [app/scripts/activity-check.mjs](../app/scripts/activity-check.mjs) runs all of these in one go (see "Running in production" below).

## 1. Who holds a valid session right now

```sql
SELECT u.id, u.email, u.display_name, s.method,
       s.created_at AS session_started, s.expires_at, u.last_login_at,
       (SELECT group_concat(role) FROM user_roles r WHERE r.user_id = u.id) AS roles
FROM sessions s
JOIN users u ON u.id = s.user_id
WHERE s.revoked_at IS NULL
  AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
ORDER BY s.created_at DESC;
```

## 2. When the last bid was placed, on any lot

```sql
SELECT b.created_at, l.number AS lot, l.title_pl,
       b.amount_grosz / 100.0 AS amount_pln, u.email
FROM bids b
JOIN lots l ON l.id = b.lot_id
JOIN users u ON u.id = b.user_id
ORDER BY b.created_at DESC
LIMIT 1;
```

## 3. A single activity summary to check before you deploy

```sql
SELECT
  (SELECT max(created_at) FROM bids)                       AS last_bid,
  (SELECT max(last_login_at) FROM users)                   AS last_login,
  (SELECT max(created_at) FROM login_requests)             AS last_login_request,
  (SELECT max(at) FROM audit_log)                          AS last_audit_event,
  (SELECT count(*) FROM login_requests
     WHERE approved_at IS NULL
       AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')) AS logins_pending_now,
  (SELECT count(*) FROM bids
     WHERE created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')) AS bids_last_15m,
  (SELECT count(*) FROM audit_log
     WHERE at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes'))          AS events_last_15m;
```

`logins_pending_now` matters most here. If it's above 0, someone has requested a login email and hasn't confirmed it yet, so restarting the service right then could interrupt their sign-in.

## 4. The latest events of any kind (bids, logins, organizer edits)

```sql
SELECT a.at, a.action, a.entity, a.entity_id, u.email
FROM audit_log a
LEFT JOIN users u ON u.id = a.actor_user_id
ORDER BY a.id DESC
LIMIT 20;
```

## 5. Activity per hour today

Use this to find a quiet period for the update.

```sql
SELECT substr(at, 1, 13) AS hour_utc, count(*) AS events,
       sum(action = 'bid.accepted') AS bids,
       sum(action LIKE 'auth.%')    AS auth_events
FROM audit_log
WHERE at >= strftime('%Y-%m-%d', 'now')
GROUP BY hour_utc
ORDER BY hour_utc;
```

The hours are in UTC, so add 1h for Warsaw time in winter.

## Running in production (Docker)

In production the app runs in the container `auction-app` with the named volume `auction-data` mounted at `/data`, so the database is `/data/auction.db` (`DATA_DIR=/data`; see [deployment.md](deployment.md)). The image is `node:24-slim` and has no `sqlite3` CLI, so the script is Node (`node:sqlite`, opened read-only) and runs inside the container.

Without rebuilding the image, pipe the script into the container's Node over SSH. Replace `user@host` with your Docker host:

```
ssh user@host 'docker exec -i auction-app node --input-type=module -' < scripts/activity-check.mjs
```

Once an image built after this change is deployed, the script is already at `/app/scripts/`:

```
ssh user@host docker exec auction-app node scripts/activity-check.mjs
```

To check a specific DB file (for example a backup), pass the path as an argument, e.g. `... node scripts/activity-check.mjs /data/backups/auction-<stamp>.db`. With the stdin form, add the path after the `-`.

Locally: `node scripts/activity-check.mjs [data/auction.db]`.
