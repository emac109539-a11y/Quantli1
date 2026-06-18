-- Quantli D1 schema. Apply with:
--   wrangler d1 execute quantli --file=./schema.sql            (local)
--   wrangler d1 execute quantli --remote --file=./schema.sql   (production)

CREATE TABLE IF NOT EXISTS users (
  id                     TEXT PRIMARY KEY,
  email                  TEXT UNIQUE NOT NULL,
  password_salt          TEXT NOT NULL,
  password_hash          TEXT NOT NULL,
  plan                   TEXT DEFAULT 'free',
  subscription_status    TEXT DEFAULT 'inactive',   -- inactive | trialing | active | past_due | canceled
  stripe_customer_id     TEXT,
  stripe_subscription_id TEXT,
  created_at             INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS watchlist_items (
  user_id    TEXT NOT NULL,
  symbol     TEXT NOT NULL,
  created_at INTEGER,
  PRIMARY KEY (user_id, symbol)
);

CREATE TABLE IF NOT EXISTS alerts (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  symbol     TEXT NOT NULL,
  type       TEXT DEFAULT 'price',
  operator   TEXT,            -- '>' or '<'
  threshold  REAL,
  active      INTEGER DEFAULT 1,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_alerts_user ON alerts(user_id);

CREATE TABLE IF NOT EXISTS ideas (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  symbol     TEXT,
  note       TEXT,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ideas_user ON ideas(user_id);

CREATE TABLE IF NOT EXISTS settings (
  user_id        TEXT PRIMARY KEY,
  notify_alerts  INTEGER DEFAULT 1,
  notify_signals INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS portfolio_positions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  symbol     TEXT NOT NULL,
  quantity   REAL,
  cost_basis REAL,
  opened_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pos_user ON portfolio_positions(user_id);

CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  type       TEXT,           -- 'alert' | 'signal'
  title      TEXT,
  body       TEXT,
  citations  TEXT,           -- JSON string
  read        INTEGER DEFAULT 0,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id);
