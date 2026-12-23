-- One row per laptop and day, because the free plan limits how many rows can be written.
-- sites is JSON: {"example.com": [times opened, bytes, last opened]}
CREATE TABLE days (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  up INTEGER NOT NULL DEFAULT 0,
  down INTEGER NOT NULL DEFAULT 0,
  peak INTEGER NOT NULL DEFAULT 0,
  sites TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (day, user_id, device_id)
) WITHOUT ROWID;

-- An empty user_id means everyone.
CREATE TABLE blocks (
  user_id TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, site)
) WITHOUT ROWID;

-- Bits per second over the last minute.
ALTER TABLE devices ADD COLUMN speed INTEGER NOT NULL DEFAULT 0;
-- The last work site test, as JSON.
ALTER TABLE proxies ADD COLUMN site_test TEXT;
