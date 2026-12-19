-- Initial schema. Money is integer grosz. Timestamps are server-generated ISO 8601 UTC strings.
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  employee_id TEXT,
  locale TEXT NOT NULL DEFAULT 'pl' CHECK (locale IN ('pl', 'en')),
  synthetic INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE user_roles (
  user_id INTEGER NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('organizer', 'owner')),
  granted_by INTEGER REFERENCES users(id),
  granted_at TEXT NOT NULL,
  PRIMARY KEY (user_id, role)
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  csrf TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('email_link', 'email_code', 'oidc', 'seed')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_requests (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  link_hash TEXT NOT NULL UNIQUE,
  code_hash TEXT NOT NULL,
  poll_hash TEXT NOT NULL,
  return_to TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  approved_at TEXT,
  approved_via TEXT CHECK (approved_via IN ('link', 'code')),
  claimed_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX login_requests_email ON login_requests(email, created_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id)
);

CREATE TABLE lots (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'withdrawn')),
  category TEXT NOT NULL,
  title_pl TEXT NOT NULL,
  title_en TEXT NOT NULL DEFAULT '',
  description_pl TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  fulfillment_pl TEXT NOT NULL DEFAULT '',
  fulfillment_en TEXT NOT NULL DEFAULT '',
  image TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  opening_price_grosz INTEGER CHECK (opening_price_grosz IS NULL OR opening_price_grosz > 0),
  suggested_price_grosz INTEGER CHECK (suggested_price_grosz IS NULL OR suggested_price_grosz > 0),
  donor_name TEXT,
  donor_email TEXT,
  donor_notes TEXT,
  donor_user_id INTEGER REFERENCES users(id),
  mode TEXT NOT NULL DEFAULT 'paper' CHECK (mode IN ('stage', 'paper')),
  stage_order INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE bids (
  id INTEGER PRIMARY KEY,
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount_grosz INTEGER NOT NULL CHECK (amount_grosz > 0),
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
-- Accepted bids strictly increase per lot, so one amount can be accepted at most once.
CREATE UNIQUE INDEX bids_lot_amount ON bids(lot_id, amount_grosz);

-- Cutoff snapshot: the amount each lot carries into the canteen.
CREATE TABLE handoff (
  lot_id INTEGER PRIMARY KEY REFERENCES lots(id),
  amount_grosz INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('online', 'opening')),
  high_bid_id INTEGER REFERENCES bids(id),
  snapshot_at TEXT NOT NULL
);

CREATE TABLE results (
  lot_id INTEGER PRIMARY KEY REFERENCES lots(id),
  outcome TEXT NOT NULL CHECK (outcome IN ('sold', 'unsold')),
  winner_user_id INTEGER REFERENCES users(id),
  pledge_grosz INTEGER,
  source TEXT CHECK (source IN ('online', 'stage', 'paper')),
  note TEXT NOT NULL DEFAULT '',
  recorded_by INTEGER NOT NULL REFERENCES users(id),
  recorded_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK (
    (outcome = 'sold' AND winner_user_id IS NOT NULL AND pledge_grosz > 0 AND source IS NOT NULL)
    OR (outcome = 'unsold' AND winner_user_id IS NULL AND pledge_grosz IS NULL)
  )
);

CREATE TABLE participation (
  id INTEGER PRIMARY KEY,
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('in_person')),
  recorded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (lot_id, user_id, kind)
);

CREATE TABLE settlements (
  lot_id INTEGER PRIMARY KEY REFERENCES lots(id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'handed_over')),
  evidence TEXT,
  verified_by INTEGER REFERENCES users(id),
  verified_at TEXT,
  handover_kind TEXT CHECK (handover_kind IN ('physical', 'service_intro')),
  handover_note TEXT,
  handover_by INTEGER REFERENCES users(id),
  handover_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK (status = 'pending' OR (verified_at IS NOT NULL AND evidence IS NOT NULL)),
  CHECK (status <> 'handed_over' OR handover_at IS NOT NULL)
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  actor_user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  data TEXT
);
CREATE INDEX audit_entity ON audit_log(entity, entity_id);
