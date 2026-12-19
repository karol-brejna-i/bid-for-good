-- Per-lot close. channel 'canteen' lots (mode stage or paper) close online at window.canteen_closes_at and
-- continue in the canteen; channel 'online' lots are online-only and close at window.closes_at.
-- The API exposes mode = 'online' for online-only lots, otherwise the stage/paper mode.
ALTER TABLE lots ADD COLUMN channel TEXT NOT NULL DEFAULT 'online' CHECK (channel IN ('online', 'canteen'));
UPDATE lots SET channel = 'canteen' WHERE mode = 'stage';
