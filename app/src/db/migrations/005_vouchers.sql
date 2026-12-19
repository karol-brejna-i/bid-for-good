-- Printable vouchers for lots fulfilled later (services, made-to-order items).
ALTER TABLE lots ADD COLUMN voucher INTEGER NOT NULL DEFAULT 0 CHECK (voucher IN (0, 1));
UPDATE lots SET voucher = 1 WHERE category = 'service';

-- One stable code per lot, issued on the first print; reprints reuse it.
CREATE TABLE vouchers (
  lot_id INTEGER PRIMARY KEY REFERENCES lots(id),
  code TEXT NOT NULL UNIQUE,
  issued_by INTEGER REFERENCES users(id),
  issued_at TEXT NOT NULL
);
