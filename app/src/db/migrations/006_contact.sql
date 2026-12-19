-- Organizers shown as contacts on the Rules page (owners choose them).
ALTER TABLE users ADD COLUMN contact INTEGER NOT NULL DEFAULT 0 CHECK (contact IN (0, 1));
