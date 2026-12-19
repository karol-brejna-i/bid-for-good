-- Emails sent per Europe/Warsaw day and per provider (quota tracking and failover).
CREATE TABLE mail_counts (
  day TEXT NOT NULL,          -- YYYY-MM-DD in Europe/Warsaw
  provider TEXT NOT NULL,     -- primary | fallback | outbox
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,            -- SMTP code and short reason only; never the message body
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day, provider)
);
