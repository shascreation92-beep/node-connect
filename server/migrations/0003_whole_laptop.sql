-- May this person send the whole laptop through the IP, not only the work browser?
ALTER TABLE users ADD COLUMN whole_laptop INTEGER NOT NULL DEFAULT 0;
