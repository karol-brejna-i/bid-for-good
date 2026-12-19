-- Post-auction thank-you mails (winners and donors). One row per send attempt; the mail body is never stored.
CREATE TABLE thanks_mails (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('winner', 'donor')),
  recipient_key TEXT NOT NULL,
  email TEXT NOT NULL,
  lots TEXT NOT NULL, -- JSON array of lot numbers
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  provider TEXT,
  error TEXT, -- short reason from describeError(), never the body
  sent_by INTEGER NOT NULL REFERENCES users(id),
  sent_at TEXT NOT NULL
);
CREATE INDEX thanks_mails_key ON thanks_mails (recipient_key, sent_at);

-- Operator edits of a generated mail (subject + text). generated_hash = sha256 of generated subject + newline + text at save time (detects stale edits).
CREATE TABLE thanks_overrides (
  recipient_key TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  text TEXT NOT NULL,
  generated_hash TEXT NOT NULL,
  updated_by INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL
);
ALTER TABLE thanks_mails ADD COLUMN edited INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1));
