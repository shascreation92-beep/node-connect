CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  facts TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
