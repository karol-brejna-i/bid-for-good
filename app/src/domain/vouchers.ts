// Vouchers: a printable card the winner gets for a lot fulfilled later. Printing is allowed at any
// time (before or after the result and payment); the code is issued once per lot and reused on reprints.
import { randomInt } from 'node:crypto';
import type { Db } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { audit } from './audit.ts';
import { badRequest, conflict } from './errors.ts';
import { listLots, requireLot, type LotView } from './lots.ts';
import { readAuctionSettings } from './settings.ts';

// No 0/O, 1/I/L: the code is read aloud and typed by hand.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const randomPart = (n: number) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export interface IssuedVoucher { lot: LotView; code: string; issuedAt: string }

function codePrefix(db: Db): string {
  const year = new Date(readAuctionSettings(db).opensAt || Date.now()).getUTCFullYear();
  return 'AUK' + String(year).slice(-2);
}

/** Lots to print: the given numbers (any confirmed lot), or every confirmed lot flagged for a voucher. */
function selectLots(db: Db, numbers: unknown): LotView[] {
  if (numbers === undefined || numbers === null) return listLots(db, "l.status = 'confirmed' AND l.voucher = 1");
  if (!Array.isArray(numbers) || numbers.length === 0 || numbers.length > 200 || numbers.some((n) => typeof n !== 'string')) throw badRequest('invalid_lot_numbers');
  return [...new Set(numbers as string[])].map((n) => {
    const lot = requireLot(db, n);
    if (lot.status !== 'confirmed') throw conflict('lot_not_confirmed', { number: n });
    return lot;
  });
}

export function issueVouchers(db: Db, actor: number, numbers: unknown): IssuedVoucher[] {
  return tx(db, () => {
    const lots = selectLots(db, numbers);
    const find = db.prepare('SELECT code, issued_at FROM vouchers WHERE lot_id = ?');
    const insert = db.prepare('INSERT INTO vouchers (lot_id, code, issued_by, issued_at) VALUES (?, ?, ?, ?) ON CONFLICT(code) DO NOTHING');
    const prefix = codePrefix(db);
    return lots.map((lot) => {
      const existing = find.get(lot.id) as { code: string; issued_at: string } | undefined;
      if (existing) return { lot, code: existing.code, issuedAt: existing.issued_at };
      const at = new Date().toISOString();
      for (let i = 0; i < 10; i++) {
        const code = prefix + '-' + lot.number + '-' + randomPart(4);
        if (insert.run(lot.id, code, actor, at).changes) {
          audit(db, actor, 'voucher.issued', 'lot', lot.number, { code });
          return { lot, code, issuedAt: at };
        }
      }
      throw conflict('voucher_code_exhausted');
    });
  });
}
