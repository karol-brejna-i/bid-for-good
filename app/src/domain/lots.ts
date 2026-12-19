import type { Db } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { audit } from './audit.ts';
import { badRequest, conflict, notFound } from './errors.ts';
import { readAuctionSettings } from './settings.ts';
import { lotPhase, type Channel } from './window.ts';

export type LotStatus = 'draft' | 'confirmed' | 'withdrawn';
export interface LotRow {
  id: number;
  number: string;
  status: LotStatus;
  category: string;
  title_pl: string;
  title_en: string;
  description_pl: string;
  description_en: string;
  fulfillment_pl: string;
  fulfillment_en: string;
  image: string | null;
  sample: number;
  voucher: number;
  opening_price_grosz: number | null;
  suggested_price_grosz: number | null;
  donor_name: string | null;
  donor_email: string | null;
  donor_notes: string | null;
  donor_user_id: number | null;
  mode: 'stage' | 'paper';
  channel: 'online' | 'canteen'; // online-only, or canteen (stage/paper) with the earlier online close
  stage_order: number | null;
  version: number;
  created_at: string;
  updated_at: string;
}
/** A lot joined with its derived auction state. */
export interface LotView extends LotRow {
  high_grosz: number | null;
  high_bid_id: number | null;
  high_user_id: number | null;
  bid_count: number;
  handoff_grosz: number | null;
  handoff_source: 'online' | 'opening' | null;
  outcome: 'sold' | 'unsold' | null;
  pledge_grosz: number | null;
  winner_user_id: number | null;
  result_source: string | null;
}

export const CATEGORIES = ['item', 'service'] as const;
const LOT_VIEW_SQL = `
SELECT l.*,
  hb.amount_grosz AS high_grosz, hb.id AS high_bid_id, hb.user_id AS high_user_id,
  (SELECT COUNT(*) FROM bids b WHERE b.lot_id = l.id) AS bid_count,
  h.amount_grosz AS handoff_grosz, h.source AS handoff_source,
  r.outcome AS outcome, r.pledge_grosz AS pledge_grosz, r.winner_user_id AS winner_user_id, r.source AS result_source
FROM lots l
LEFT JOIN bids hb ON hb.id = (SELECT id FROM bids b2 WHERE b2.lot_id = l.id ORDER BY amount_grosz DESC LIMIT 1)
LEFT JOIN handoff h ON h.lot_id = l.id
LEFT JOIN results r ON r.lot_id = l.id`;

export function listLots(db: Db, where = '1=1', ...params: (string | number)[]): LotView[] {
  return db.prepare(LOT_VIEW_SQL + ' WHERE ' + where + ' ORDER BY l.number').all(...params) as unknown as LotView[];
}
export function getLot(db: Db, number: string): LotView | null {
  return (listLots(db, 'l.number = ?', number)[0] as LotView | undefined) ?? null;
}
export function requireLot(db: Db, number: string): LotView {
  const lot = getLot(db, number);
  if (!lot) throw notFound('lot_not_found');
  return lot;
}

export function openingOf(lot: Pick<LotRow, 'opening_price_grosz'>, defaultGrosz: number): number {
  return lot.opening_price_grosz ?? defaultGrosz;
}

/** The amount a lot carries into the canteen. After the close it is the snapshot; before, the live value. */
export function handoffAmount(lot: LotView, defaultGrosz: number): { amount: number; source: 'online' | 'opening' } {
  if (lot.handoff_grosz !== null && lot.handoff_source) return { amount: lot.handoff_grosz, source: lot.handoff_source };
  if (lot.high_grosz !== null) return { amount: lot.high_grosz, source: 'online' };
  return { amount: openingOf(lot, defaultGrosz), source: 'opening' };
}

/**
 * Freezes the handoff amount of confirmed lots. Runs inside a close transaction. 'canteen' covers canteen lots
 * at the canteen close; 'online' covers every lot not yet frozen at the final close. Existing snapshots stay.
 */
export function snapshotHandoff(db: Db, at: string, scope: 'canteen' | 'online'): number {
  const s = readAuctionSettings(db);
  const lots = listLots(db, "l.status = 'confirmed' AND h.lot_id IS NULL" + (scope === 'canteen' ? " AND l.channel = 'canteen'" : ''));
  const ins = db.prepare(
    'INSERT INTO handoff (lot_id, amount_grosz, source, high_bid_id, snapshot_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(lot_id) DO NOTHING',
  );
  for (const lot of lots) {
    const high = lot.high_grosz;
    ins.run(lot.id, high ?? openingOf(lot, s.openingGrosz), high !== null ? 'online' : 'opening', lot.high_bid_id, at);
  }
  return lots.length;
}

// ---- organizer edits -------------------------------------------------------

const TEXT_FIELDS = ['title_pl', 'title_en', 'description_pl', 'description_en', 'fulfillment_pl', 'fulfillment_en', 'donor_name', 'donor_email', 'donor_notes'] as const;
export interface LotInput {
  number?: unknown;
  category?: unknown;
  title_pl?: unknown;
  title_en?: unknown;
  description_pl?: unknown;
  description_en?: unknown;
  fulfillment_pl?: unknown;
  fulfillment_en?: unknown;
  donor_name?: unknown;
  donor_email?: unknown;
  donor_notes?: unknown;
  image?: unknown;
  voucher?: unknown; // boolean; on create it defaults to category === 'service'
  opening_price_pln?: unknown; // null clears the override (global default applies)
  suggested_price_pln?: unknown;
}

function cleanText(v: unknown, field: string, max: number): string {
  if (v === null) return '';
  if (typeof v !== 'string') throw badRequest('invalid_field', { field });
  const s = v.normalize('NFC').trim();
  if (s.length > max) throw badRequest('field_too_long', { field, max });
  return s;
}
function plnOrNull(v: unknown, field: string): number | null {
  if (v === null || v === '') return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 100000) throw badRequest('invalid_amount', { field });
  return v * 100;
}
function lotNumber(v: unknown): string {
  if (typeof v !== 'string' || !/^\d{2,3}$/.test(v)) throw badRequest('invalid_lot_number');
  return v;
}

export function createLot(db: Db, actor: number, input: LotInput): LotView {
  return tx(db, () => {
    const number = lotNumber(input.number);
    if (db.prepare('SELECT 1 FROM lots WHERE number = ?').get(number)) throw conflict('lot_number_taken');
    const category = typeof input.category === 'string' && (CATEGORIES as readonly string[]).includes(input.category) ? input.category : null;
    if (!category) throw badRequest('invalid_category');
    const title = cleanText(input.title_pl, 'title_pl', 200);
    if (!title) throw badRequest('title_required');
    const at = new Date().toISOString();
    const r = db
      .prepare('INSERT INTO lots (number, category, title_pl, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(number, category, title, at, at);
    applyFields(db, Number(r.lastInsertRowid), { ...input, voucher: input.voucher ?? category === 'service' }, at, true);
    const lot = requireLot(db, number);
    audit(db, actor, 'lot.created', 'lot', number, { title });
    return lot;
  });
}

function applyFields(db: Db, id: number, input: LotInput, at: string, creating: boolean): string[] {
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const f of TEXT_FIELDS) {
    if (input[f] === undefined) continue;
    const max = f.startsWith('description') || f === 'donor_notes' ? 4000 : 500;
    const v = cleanText(input[f], f, max);
    if (f === 'title_pl' && !v) throw badRequest('title_required');
    if (f === 'donor_email' && v && !/^[^@\s]+@[^@\s]+$/.test(v)) throw badRequest('invalid_field', { field: f });
    sets.push(f + ' = ?');
    vals.push(f.startsWith('donor_') && !v ? null : v);
  }
  if (input.category !== undefined) {
    if (typeof input.category !== 'string' || !(CATEGORIES as readonly string[]).includes(input.category)) throw badRequest('invalid_category');
    sets.push('category = ?');
    vals.push(input.category);
  }
  if (input.image !== undefined) {
    if (input.image !== null && (typeof input.image !== 'string' || !/^[a-z0-9][a-z0-9/_.-]{0,120}$/i.test(input.image) || input.image.includes('..'))) throw badRequest('invalid_image');
    sets.push('image = ?');
    vals.push(input.image as string | null);
  }
  if (input.voucher !== undefined) {
    if (typeof input.voucher !== 'boolean') throw badRequest('invalid_field', { field: 'voucher' });
    sets.push('voucher = ?');
    vals.push(input.voucher ? 1 : 0);
  }
  if (input.opening_price_pln !== undefined) { sets.push('opening_price_grosz = ?'); vals.push(plnOrNull(input.opening_price_pln, 'opening_price_pln')); }
  if (input.suggested_price_pln !== undefined) { sets.push('suggested_price_grosz = ?'); vals.push(plnOrNull(input.suggested_price_pln, 'suggested_price_pln')); }
  if (!sets.length) return [];
  if (!creating) sets.push('version = version + 1');
  sets.push('updated_at = ?');
  vals.push(at);
  db.prepare('UPDATE lots SET ' + sets.join(', ') + ' WHERE id = ?').run(...vals, id);
  return sets.map((s) => s.split(' ')[0]).filter((s) => !['version', 'updated_at'].includes(s));
}

/** Optimistic concurrency: the caller sends the version it edited; a stale version is rejected. */
export function updateLot(db: Db, actor: number, number: string, version: unknown, input: LotInput): LotView {
  return tx(db, () => {
    const lot = requireLot(db, number);
    if (version !== lot.version) throw conflict('stale_version', { version: lot.version });
    if (lot.outcome) throw conflict('lot_has_result');
    if (input.number !== undefined && input.number !== lot.number) throw badRequest('lot_number_immutable');
    if (input.opening_price_pln !== undefined && plnOrNull(input.opening_price_pln, 'opening_price_pln') !== lot.opening_price_grosz) {
      if (lot.bid_count > 0) throw conflict('price_locked_after_first_bid');
      if (lot.handoff_grosz !== null) throw conflict('price_locked_after_close');
    }
    const before = { ...lot };
    const changed = applyFields(db, lot.id, input, new Date().toISOString(), false);
    const after = requireLot(db, number);
    if (changed.length) {
      audit(db, actor, 'lot.updated', 'lot', number, {
        changed,
        before: Object.fromEntries(changed.map((c) => [c, (before as unknown as Record<string, unknown>)[c]])),
      });
    }
    return after;
  });
}

const TRANSITIONS: Record<LotStatus, LotStatus[]> = {
  draft: ['confirmed', 'withdrawn'],
  confirmed: ['withdrawn', 'draft'],
  withdrawn: ['confirmed', 'draft'],
};

export function setLotStatus(db: Db, actor: number, number: string, status: unknown, version: unknown): LotView {
  return tx(db, () => {
    const lot = requireLot(db, number);
    if (version !== lot.version) throw conflict('stale_version', { version: lot.version });
    if (typeof status !== 'string' || !(status in TRANSITIONS)) throw badRequest('invalid_status');
    const next = status as LotStatus;
    if (next === lot.status) return lot;
    if (!TRANSITIONS[lot.status].includes(next)) throw conflict('invalid_transition');
    if (lot.outcome) throw conflict('lot_has_result');
    if (next === 'draft' && lot.bid_count > 0) throw conflict('lot_has_bids'); // withdraw instead
    if (next === 'confirmed' && !lot.title_pl) throw badRequest('title_required');
    const at = new Date().toISOString();
    db.prepare('UPDATE lots SET status = ?, version = version + 1, updated_at = ? WHERE id = ?').run(next, at, lot.id);
    // Lots published after the close still need a handoff amount (no online bids are possible).
    const s = readAuctionSettings(db);
    if (next === 'confirmed' && lotPhase(lot, s) === 'closed' && lot.handoff_grosz === null) {
      db.prepare('INSERT INTO handoff (lot_id, amount_grosz, source, high_bid_id, snapshot_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(lot_id) DO NOTHING')
        .run(lot.id, lot.high_grosz ?? openingOf(lot, s.openingGrosz), lot.high_grosz !== null ? 'online' : 'opening', lot.high_bid_id, at);
    }
    audit(db, actor, 'lot.status_changed', 'lot', number, { from: lot.status, to: next });
    return requireLot(db, number);
  });
}

/** Stage lineup: which confirmed lots go on stage and in what order. Never touches amounts. */
export function setLineup(db: Db, actor: number, stage: unknown): LotView[] {
  if (!Array.isArray(stage) || stage.some((n) => typeof n !== 'string')) throw badRequest('invalid_lineup');
  const numbers = stage as string[];
  if (new Set(numbers).size !== numbers.length) throw badRequest('duplicate_lot_in_lineup');
  return tx(db, () => {
    const before = listLots(db, "l.mode = 'stage'").map((l) => l.number);
    for (const n of numbers) {
      const lot = requireLot(db, n);
      if (lot.status !== 'confirmed') throw conflict('lot_not_confirmed', { number: n });
      if (lot.channel !== 'canteen') throw conflict('lot_online_only', { number: n });
    }
    const at = new Date().toISOString();
    db.prepare("UPDATE lots SET mode = 'paper', stage_order = NULL, updated_at = ? WHERE mode = 'stage'").run(at);
    const upd = db.prepare("UPDATE lots SET mode = 'stage', stage_order = ?, updated_at = ? WHERE number = ?");
    numbers.forEach((n, i) => upd.run(i + 1, at, n));
    audit(db, actor, 'lineup.changed', 'lineup', null, { before, after: numbers });
    return listLots(db, "l.mode = 'stage'").sort((a, b) => (a.stage_order ?? 0) - (b.stage_order ?? 0));
  });
}

/**
 * Moves lots between online-only and the canteen, all or nothing. A lot whose online bidding has closed is
 * locked, and no lot can join the canteen after the canteen close. Lots leaving the canteen leave the lineup.
 */
export function setChannel(db: Db, actor: number, numbers: unknown, channel: unknown): LotView[] {
  if (!Array.isArray(numbers) || !numbers.length || numbers.some((n) => typeof n !== 'string')) throw badRequest('invalid_lots');
  if (channel !== 'online' && channel !== 'canteen') throw badRequest('invalid_channel');
  const target = channel as Channel;
  return tx(db, () => {
    const s = readAuctionSettings(db);
    const lots = (numbers as string[]).map((n) => requireLot(db, n));
    const changed = lots.filter((l) => l.channel !== target);
    for (const l of changed) {
      if (l.outcome) throw conflict('lot_has_result', { number: l.number });
      if (lotPhase(l, s) === 'closed' || l.handoff_grosz !== null) throw conflict('lot_closed', { number: l.number });
      if (lotPhase({ channel: target }, s) === 'closed') throw conflict(target === 'canteen' ? 'canteen_closed' : 'window_closed', { number: l.number });
    }
    const at = new Date().toISOString();
    const upd = target === 'online'
      ? db.prepare("UPDATE lots SET channel = 'online', mode = 'paper', stage_order = NULL, version = version + 1, updated_at = ? WHERE id = ?")
      : db.prepare("UPDATE lots SET channel = 'canteen', version = version + 1, updated_at = ? WHERE id = ?");
    for (const l of changed) upd.run(at, l.id);
    if (changed.length) audit(db, actor, 'lots.channel_changed', 'lots', null, { channel: target, lots: changed.map((l) => l.number) });
    return lots.map((l) => requireLot(db, l.number));
  });
}
