-- A backup IP waits empty until another IP fails.
ALTER TABLE proxies ADD COLUMN is_backup INTEGER NOT NULL DEFAULT 0;
-- new, ok, slow, country, down
ALTER TABLE proxies ADD COLUMN health TEXT NOT NULL DEFAULT 'new';
ALTER TABLE proxies ADD COLUMN fails INTEGER NOT NULL DEFAULT 0;
ALTER TABLE proxies ADD COLUMN latency INTEGER;
ALTER TABLE proxies ADD COLUMN seen_country TEXT;
ALTER TABLE proxies ADD COLUMN checked_at INTEGER NOT NULL DEFAULT 0;

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE phones (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
