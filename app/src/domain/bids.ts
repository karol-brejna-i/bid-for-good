import type { Db } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { audit } from './audit.ts';
import { HttpError, badRequest, conflict } from './errors.ts';
import { getLot, openingOf, type LotView } from './lots.ts';
import { readAuctionSettings } from './settings.ts';
import { materializeScheduledClose, phaseOf } from './window.ts';

export const MAX_BID_GROSZ = 100_000_00;

export interface BidRow {
  id: number;
  lot_id: number;
  user_id: number;
  amount_grosz: number;
  idempotency_key: string;
  created_at: string;
}

export function minimumBid(lot: LotView, openingDefault: number, increment: number): number {
  return lot.high_grosz !== null ? lot.high_grosz + increment : openingOf(lot, openingDefault);
}

export interface PlaceBidResult {
  bid: BidRow;
  replayed: boolean;
  lot: LotView;
}

/**
 * Accepts or rejects one online bid. Everything runs in a single BEGIN IMMEDIATE transaction,
 * so concurrent bids are serialized and exactly one of two equal bids at the minimum wins.
 * The idempotency key identifies one bid intent: a retry with the same key returns the original
 * acceptance instead of creating a second bid.
 */
export function placeBid(
  db: Db,
  input: { userId: number; lotNumber: string; amountGrosz: unknown; idempotencyKey: unknown },
): PlaceBidResult {
  const key = input.idempotencyKey;
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(key)) throw badRequest('invalid_idempotency_key');
  const amount = input.amountGrosz;
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0) throw badRequest('invalid_amount');
  if (amount % 100 !== 0) throw badRequest('whole_pln_only');
  if (amount > MAX_BID_GROSZ) throw badRequest('bid_too_high', { maximumGrosz: MAX_BID_GROSZ });

  return tx(db, () => {
    const existing = db.prepare('SELECT * FROM bids WHERE user_id = ? AND idempotency_key = ?').get(input.userId, key) as BidRow | undefined;
    if (existing) {
      const lot = getLot(db, input.lotNumber);
      if (!lot || existing.lot_id !== lot.id || existing.amount_grosz !== amount) throw conflict('idempotency_conflict');
      return { bid: existing, replayed: true, lot };
    }
    const now = new Date();
    materializeScheduledClose(db, now);
    const settings = readAuctionSettings(db);
    const lot = getLot(db, input.lotNumber);
    // Each lot follows the close of its channel (canteen lots close earlier than online-only ones).
    const phase = lot ? phaseOf(settings, now, lot.channel) : phaseOf(settings, now);
    if (phase !== 'open') throw new HttpError(409, 'window_' + phase, { phase });
    if (!lot || lot.status !== 'confirmed' || lot.outcome) throw new HttpError(409, 'lot_unavailable');
    const minimum = minimumBid(lot, settings.openingGrosz, settings.incrementGrosz);
    if (amount < minimum) {
      throw new HttpError(409, 'bid_too_low', { minimumGrosz: minimum, highGrosz: lot.high_grosz });
    }
    const at = now.toISOString();
    const r = db
      .prepare('INSERT INTO bids (lot_id, user_id, amount_grosz, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(lot.id, input.userId, amount, key, at);
    const bid = db.prepare('SELECT * FROM bids WHERE id = ?').get(Number(r.lastInsertRowid)) as unknown as BidRow;
    audit(db, input.userId, 'bid.accepted', 'lot', lot.number, { bidId: bid.id, amountGrosz: amount, previousHighGrosz: lot.high_grosz }, at);
    return { bid, replayed: false, lot: getLot(db, input.lotNumber)! };
  });
}

export function userLastBids(db: Db, userId: number): Map<number, number> {
  const rows = db.prepare('SELECT lot_id, MAX(amount_grosz) AS a FROM bids WHERE user_id = ? GROUP BY lot_id').all(userId) as { lot_id: number; a: number }[];
  return new Map(rows.map((r) => [r.lot_id, r.a]));
}
