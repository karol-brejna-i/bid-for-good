-- Paper/stage reconciliation details on results.
ALTER TABLE results ADD COLUMN start_grosz_used INTEGER; -- the starting amount the MC or paper sheet actually used
ALTER TABLE results ADD COLUMN reconciliation_note TEXT NOT NULL DEFAULT '';
