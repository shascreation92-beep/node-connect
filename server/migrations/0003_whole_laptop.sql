-- No longer read: since app 1.3.0 every connection covers the whole laptop. Kept, because databases already have it.
ALTER TABLE users ADD COLUMN whole_laptop INTEGER NOT NULL DEFAULT 0;
