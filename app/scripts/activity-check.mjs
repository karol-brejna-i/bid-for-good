// Read-only activity check: who is logged in, last bid, pending logins, recent events.
// Run it before updating/restarting the service. See docs/activity-queries.md.
// Plain JS on purpose (no TS syntax) so it can be piped into a running container's node via stdin.
//
// Production (container has no sqlite3 CLI; DB is /data/auction.db via DATA_DIR):
//   ssh user@host 'docker exec -i auction-app node --input-type=module -' < scripts/activity-check.mjs
//   or, once the image contains it: docker exec auction-app node scripts/activity-check.mjs
// Local: node scripts/activity-check.mjs [path/to/auction.db]
import { DatabaseSync } from 'node:sqlite';

const file = process.argv[2] || process.env.DB_FILE || (process.env.DATA_DIR || 'data') + '/auction.db';
const db = new DatabaseSync(file, { readOnly: true });
db.exec('PRAGMA busy_timeout = 5000');

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const AGO15 = "strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')";

function show(title, sql) {
  console.log('\n=== ' + title + ' ===');
  const rows = db.prepare(sql).all().map((r) => ({ ...r }));
  if (rows.length === 0) console.log('(none)');
  else console.table(rows);
}

console.log('Database: ' + file);
console.log('Server time (UTC): ' + new Date().toISOString());

show('1. Valid sessions right now', `
SELECT u.id, u.email, u.display_name, s.method,
       s.created_at AS session_started, s.expires_at, u.last_login_at,
       (SELECT group_concat(role) FROM user_roles r WHERE r.user_id = u.id) AS roles
FROM sessions s
JOIN users u ON u.id = s.user_id
WHERE s.revoked_at IS NULL AND s.expires_at > ${NOW}
ORDER BY s.created_at DESC`);

show('2. Last bid (any lot)', `
SELECT b.created_at, l.number AS lot, l.title_pl,
       b.amount_grosz / 100.0 AS amount_pln, u.email
FROM bids b
JOIN lots l ON l.id = b.lot_id
JOIN users u ON u.id = b.user_id
ORDER BY b.created_at DESC
LIMIT 1`);

show('3. Activity summary', `
SELECT
  (SELECT max(created_at) FROM bids)           AS last_bid,
  (SELECT max(last_login_at) FROM users)       AS last_login,
  (SELECT max(created_at) FROM login_requests) AS last_login_request,
  (SELECT max(at) FROM audit_log)              AS last_audit_event,
  (SELECT count(*) FROM login_requests
     WHERE approved_at IS NULL AND expires_at > ${NOW}) AS logins_pending_now,
  (SELECT count(*) FROM bids WHERE created_at > ${AGO15})  AS bids_last_15m,
  (SELECT count(*) FROM audit_log WHERE at > ${AGO15})     AS events_last_15m`);

show('4. Latest 20 audit events', `
SELECT a.at, a.action, a.entity, a.entity_id, u.email
FROM audit_log a
LEFT JOIN users u ON u.id = a.actor_user_id
ORDER BY a.id DESC
LIMIT 20`);

show('5. Activity per hour today (UTC; +1h for Warsaw in winter)', `
SELECT substr(at, 1, 13) AS hour_utc, count(*) AS events,
       sum(action = 'bid.accepted') AS bids,
       sum(action LIKE 'auth.%')    AS auth_events
FROM audit_log
WHERE at >= strftime('%Y-%m-%d', 'now')
GROUP BY hour_utc
ORDER BY hour_utc`);
