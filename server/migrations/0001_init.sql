CREATE TABLE users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  google_sub  TEXT NOT NULL UNIQUE,
  email       TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  credits     INTEGER NOT NULL CHECK (credits >= 0),
  used        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX users_email ON users(email);

CREATE TABLE credit_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  message     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending', -- pending | granted | rejected
  granted     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE INDEX credit_requests_status ON credit_requests(status);

CREATE TABLE usage_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  kind        TEXT NOT NULL,   -- links | article
  url         TEXT NOT NULL,
  credits     INTEGER NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX usage_log_user ON usage_log(user_id, created_at);

CREATE TABLE rate_limits (
  user_id     INTEGER NOT NULL,
  window      INTEGER NOT NULL,  -- unix minute
  count       INTEGER NOT NULL,
  PRIMARY KEY (user_id, window)
);
