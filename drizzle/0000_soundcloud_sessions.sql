CREATE TABLE soundcloud_sessions (
  id TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0
);
