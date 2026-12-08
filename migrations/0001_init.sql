-- Zindagi Studio: multi-account Instagram automation

CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  fb_user_id    TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL DEFAULT 'client',          -- owner | client
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessions (
  token_hash    TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at    TEXT NOT NULL
);

-- short-lived: Facebook pages found at login, waiting for the user to pick which Instagram to connect
CREATE TABLE pending_links (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data_enc      TEXT NOT NULL,
  expires_at    TEXT NOT NULL
);

CREATE TABLE accounts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ig_user_id    TEXT NOT NULL UNIQUE,
  ig_username   TEXT NOT NULL,
  ig_picture    TEXT NOT NULL DEFAULT '',
  page_id       TEXT NOT NULL,
  page_name     TEXT NOT NULL DEFAULT '',
  token_enc     TEXT NOT NULL,                           -- AES-GCM encrypted page token
  status        TEXT NOT NULL DEFAULT 'setup',           -- setup | active | paused | error
  status_note   TEXT NOT NULL DEFAULT '',
  settings      TEXT NOT NULL DEFAULT '{}',              -- JSON, see src/settings.js
  followers     INTEGER NOT NULL DEFAULT 0,
  media_count   INTEGER NOT NULL DEFAULT 0,
  token_checked TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE posts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  slot_at       TEXT NOT NULL,                           -- UTC ISO time the post goes live
  slot_label    TEXT NOT NULL DEFAULT '',                -- e.g. "06:00"
  kind          TEXT NOT NULL DEFAULT 'image',           -- image | reel
  topic         TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'planned',
  -- planned -> rendering -> ready -> (approved) -> queued (IG container made) -> published
  --                                    \-> skipped | failed
  content       TEXT NOT NULL DEFAULT '{}',              -- JSON: texts, hook, prompts
  caption       TEXT NOT NULL DEFAULT '',
  media_key     TEXT NOT NULL DEFAULT '',
  thumb_ms      INTEGER NOT NULL DEFAULT 0,
  container_id  TEXT NOT NULL DEFAULT '',
  ig_media_id   TEXT NOT NULL DEFAULT '',
  permalink     TEXT NOT NULL DEFAULT '',
  likes         INTEGER NOT NULL DEFAULT 0,
  comments      INTEGER NOT NULL DEFAULT 0,
  reach         INTEGER NOT NULL DEFAULT 0,
  views         INTEGER NOT NULL DEFAULT 0,
  error         TEXT NOT NULL DEFAULT '',
  attempts      INTEGER NOT NULL DEFAULT 0,
  render_at     TEXT,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, slot_at)
);
CREATE INDEX posts_status ON posts(status, slot_at);

-- every text written for an account: stock (used_at NULL) + history (never repeat)
CREATE TABLE quotes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  topic         TEXT NOT NULL DEFAULT '',
  text          TEXT NOT NULL,
  prompt        TEXT NOT NULL DEFAULT '',
  norm          TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT '',
  used_at       TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX quotes_stock ON quotes(account_id, topic, used_at);

CREATE TABLE stats (
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day           TEXT NOT NULL,
  followers     INTEGER NOT NULL DEFAULT 0,
  media_count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, day)
);

CREATE TABLE events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id    INTEGER,
  level         TEXT NOT NULL DEFAULT 'info',
  message       TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
