-- One IP per person and country. users.proxy_id is the one in use, the others wait here with their place kept.
CREATE TABLE saved_ips (
  user_id TEXT NOT NULL,
  country TEXT NOT NULL,
  proxy_id TEXT NOT NULL,
  PRIMARY KEY (user_id, country)
) WITHOUT ROWID;
CREATE INDEX saved_ips_by_proxy ON saved_ips(proxy_id);

-- Countries a person may not choose, like "US,DE".
ALTER TABLE users ADD COLUMN blocked_countries TEXT NOT NULL DEFAULT '';

-- Kept ready, so a check-in does not have to look through every IP.
INSERT OR REPLACE INTO settings (key, value)
  SELECT 'countries', COALESCE(GROUP_CONCAT(DISTINCT country), '') FROM proxies WHERE enabled = 1 AND is_backup = 0;
