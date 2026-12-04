CREATE TABLE IF NOT EXISTS submissions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL,
  received_at TEXT NOT NULL,
  answers TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  user_agent TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_ip ON submissions(ip_hash, received_at);

CREATE TABLE IF NOT EXISTS app_keys (key_hash TEXT PRIMARY KEY, label TEXT NOT NULL, created_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS pair_codes (code_hash TEXT PRIMARY KEY, label TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE IF NOT EXISTS pair_failures (ip_hash TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_pf ON pair_failures(ip_hash, at);

-- Follow-up actions (acknowledge / assign / note / close) shared between the paired desktop apps.
CREATE TABLE IF NOT EXISTS actions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL);
-- Emails already sent (so two computers never send the same email twice).
CREATE TABLE IF NOT EXISTS mail_sent (key TEXT PRIMARY KEY, at TEXT NOT NULL, provider_id TEXT);
