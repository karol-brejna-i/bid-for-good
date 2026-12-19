// In-person outcomes, participation and settlement (pledge -> verified -> handed over).
import type { Db } from '../db/index.ts';
import { tx } from '../db/index.ts';
import type { Config } from '../config.ts';
import { audit } from './audit.ts';
import { HttpError, badRequest, conflict } from './errors.ts';
import { handoffAmount, requireLot } from './lots.ts';
import { readAuctionSettings } from './settings.ts';
import { currentPhase, lotPhase } from './window.ts';
import { isAllowedEmail, normalizeEmail } from '../auth/email-domain.ts';
import { findUserByEmail, upsertUser, type UserRow } from '../auth/users.ts';

export interface ResultRow {
  lot_id: number;
  outcome: 'sold' | 'unsold';
  winner_user_id: number | null;
  pledge_grosz: number | null;
  source: 'online' | 'stage' | 'paper' | null;
  note: string;
  recorded_by: number;
  recorded_at: string;
  version: number;
  start_grosz_used: number | null;
  reconciliation_note: string;
}
export interface SettlementRow {
  lot_id: number;
  status: 'pending' | 'verified' | 'handed_over';
  evidence: string | null;
  verified_by: number | null;
  verified_at: string | null;
  handover_kind: 'physical' | 'service_intro' | null;
  handover_note: string | null;
  handover_by: number | null;
  handover_at: string | null;
  version: number;
}

const text = (v: unknown, field: string, max = 500): string => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw badRequest('invalid_field', { field });
  const s = v.normalize('NFC').trim();
  if (s.length > max) throw badRequest('field_too_long', { field, max });
  return s;
};

/** Finds or creates an employee by corporate email (the identifier floor and paper bidders give). */
export function resolvePerson(db: Db, cfg: Config, email: unknown, name: unknown, field: string): UserRow {
  const e = normalizeEmail(email);
  if (!e || !isAllowedEmail(e, cfg.allowedEmailDomain)) throw badRequest('person_email_not_allowed', { field, domain: cfg.allowedEmailDomain });
  const existing = findUserByEmail(db, e);
  if (existing) return existing;
  const user = upsertUser(db, e, text(name, field + '.name', 120));
  audit(db, null, 'user.created', 'user', user.id, { via: 'organizer_entry' });
  return user;
}

export function getResult(db: Db, lotId: number): ResultRow | null {
  return (db.prepare('SELECT * FROM results WHERE lot_id = ?').get(lotId) as ResultRow | undefined) ?? null;
}
export function getSettlement(db: Db, lotId: number): SettlementRow | null {
  return (db.prepare('SELECT * FROM settlements WHERE lot_id = ?').get(lotId) as SettlementRow | undefined) ?? null;
}

export interface ResultInput {
  outcome?: unknown;
  winnerEmail?: unknown;
  winnerName?: unknown;
  pledgePln?: unknown;
  source?: unknown;
  note?: unknown;
  startPlnUsed?: unknown; // the amount the stage/paper actually started from, if known
  reconciliationNote?: unknown;
  participants?: unknown; // [{ email, name }] non-winning in-person bidders
  version?: unknown; // required when correcting an existing result
}

/**
 * Records or corrects a lot outcome after the online close. Rules:
 * - sold needs a corporate-email winner, a whole-PLN pledge >= the closed handoff amount, and a source;
 *   source 'online' means the unbeaten online bid stands: winner = online leader, pledge = that amount.
 * - if the stage/paper start differed from the authoritative handoff amount, a reconciliation note is required.
 * - corrections need the current version and a note, and are blocked once the payment is verified.
 * - an identical retry is a no-op (no duplicate outcome or participation).
 */
export function recordResult(db: Db, cfg: Config, actor: number, number: string, input: ResultInput) {
  return tx(db, () => {
    currentPhase(db); // materialize scheduled closes
    const lot = requireLot(db, number);
    if (lotPhase(lot, readAuctionSettings(db)) !== 'closed') throw conflict('window_not_closed');
    if (lot.status !== 'confirmed') throw conflict('lot_not_confirmed');
    const s = readAuctionSettings(db);
    const start = handoffAmount(lot, s.openingGrosz);
    const outcome = input.outcome;
    if (outcome !== 'sold' && outcome !== 'unsold') throw badRequest('invalid_outcome');
    const note = text(input.note, 'note', 1000);
    const recNote = text(input.reconciliationNote, 'reconciliationNote', 1000);

    let winner: UserRow | null = null, pledge: number | null = null, source: ResultRow['source'] = null, startUsed: number | null = null;
    if (outcome === 'sold') {
      if (!['online', 'stage', 'paper'].includes(input.source as string)) throw badRequest('invalid_source');
      source = input.source as ResultRow['source'];
      if (typeof input.pledgePln !== 'number' || !Number.isInteger(input.pledgePln) || input.pledgePln < 1 || input.pledgePln > 100000) throw badRequest('invalid_amount', { field: 'pledgePln' });
      pledge = input.pledgePln * 100;
      winner = resolvePerson(db, cfg, input.winnerEmail, input.winnerName, 'winner');
      if (source === 'online') {
        if (lot.high_user_id === null) throw conflict('no_online_bid');
        if (winner.id !== lot.high_user_id) throw conflict('online_winner_mismatch');
        if (pledge !== start.amount) throw conflict('online_pledge_mismatch', { expectedGrosz: start.amount });
      } else if (pledge < start.amount) {
        throw conflict('pledge_below_start', { minimumGrosz: start.amount });
      }
    }
    if (input.startPlnUsed !== undefined && input.startPlnUsed !== null && input.startPlnUsed !== '') {
      if (typeof input.startPlnUsed !== 'number' || !Number.isInteger(input.startPlnUsed) || input.startPlnUsed < 1) throw badRequest('invalid_amount', { field: 'startPlnUsed' });
      startUsed = input.startPlnUsed * 100;
      if (startUsed !== start.amount && !recNote) throw badRequest('reconciliation_note_required', { authoritativeGrosz: start.amount, usedGrosz: startUsed });
    }

    const participants: UserRow[] = [];
    if (input.participants !== undefined) {
      if (!Array.isArray(input.participants) || input.participants.length > 50) throw badRequest('invalid_participants');
      for (const [i, p] of (input.participants as { email?: unknown; name?: unknown }[]).entries()) {
        participants.push(resolvePerson(db, cfg, p?.email, p?.name, 'participants[' + i + ']'));
      }
    }

    const existing = getResult(db, lot.id);
    const same = existing && existing.outcome === outcome && existing.winner_user_id === (winner?.id ?? null) && existing.pledge_grosz === pledge &&
      existing.source === source && existing.note === note && existing.start_grosz_used === startUsed && existing.reconciliation_note === recNote;
    const at = new Date().toISOString();
    if (existing && !same) {
      if (input.version !== existing.version) throw conflict('stale_version', { version: existing.version });
      if (!note) throw badRequest('correction_note_required');
      const st = getSettlement(db, lot.id);
      if (st && st.status !== 'pending') throw conflict('settlement_in_progress', { status: st.status });
    }
    if (!existing) {
      db.prepare('INSERT INTO results (lot_id, outcome, winner_user_id, pledge_grosz, source, note, recorded_by, recorded_at, start_grosz_used, reconciliation_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(lot.id, outcome, winner?.id ?? null, pledge, source, note, actor, at, startUsed, recNote);
      audit(db, actor, 'result.recorded', 'lot', number, { outcome, winner: winner?.email ?? null, pledgeGrosz: pledge, source, startGroszUsed: startUsed, authoritativeStartGrosz: start.amount, reconciliationNote: recNote }, at);
    } else if (!same) {
      db.prepare('UPDATE results SET outcome = ?, winner_user_id = ?, pledge_grosz = ?, source = ?, note = ?, recorded_by = ?, recorded_at = ?, start_grosz_used = ?, reconciliation_note = ?, version = version + 1 WHERE lot_id = ?')
        .run(outcome, winner?.id ?? null, pledge, source, note, actor, at, startUsed, recNote, lot.id);
      audit(db, actor, 'result.corrected', 'lot', number, {
        before: { outcome: existing.outcome, winnerUserId: existing.winner_user_id, pledgeGrosz: existing.pledge_grosz, source: existing.source },
        after: { outcome, winner: winner?.email ?? null, pledgeGrosz: pledge, source }, note,
      }, at);
    }
    // Settlement follows the result: a sold lot has one pending pledge; unsold has none.
    if (outcome === 'sold') {
      db.prepare("INSERT INTO settlements (lot_id, status) VALUES (?, 'pending') ON CONFLICT(lot_id) DO NOTHING").run(lot.id);
    } else {
      db.prepare("DELETE FROM settlements WHERE lot_id = ? AND status = 'pending'").run(lot.id);
    }
    const ins = db.prepare("INSERT INTO participation (lot_id, user_id, kind, recorded_by, created_at) VALUES (?, ?, 'in_person', ?, ?) ON CONFLICT(lot_id, user_id, kind) DO NOTHING");
    const people = [...participants, ...(winner && source !== 'online' ? [winner] : [])];
    for (const p of people) {
      const r = ins.run(lot.id, p.id, actor, at);
      if (r.changes) audit(db, actor, 'participation.recorded', 'lot', number, { email: p.email }, at);
    }
    return { result: getResult(db, lot.id)!, unchanged: !!same && people.length === 0 };
  });
}

export function removeParticipant(db: Db, actor: number, number: string, userId: number) {
  return tx(db, () => {
    const lot = requireLot(db, number);
    const r = db.prepare("DELETE FROM participation WHERE lot_id = ? AND user_id = ? AND kind = 'in_person'").run(lot.id, userId);
    if (r.changes) audit(db, actor, 'participation.removed', 'lot', number, { userId });
    return { removed: r.changes > 0 };
  });
}

export function verifyPayment(db: Db, actor: number, number: string, evidence: unknown) {
  return tx(db, () => {
    const lot = requireLot(db, number);
    const st = getSettlement(db, lot.id);
    if (!st) throw conflict('no_pledge');
    if (st.status !== 'pending') throw conflict('already_verified');
    const ev = text(evidence, 'evidence', 500);
    if (!ev) throw badRequest('evidence_required');
    const at = new Date().toISOString();
    db.prepare("UPDATE settlements SET status = 'verified', evidence = ?, verified_by = ?, verified_at = ?, version = version + 1 WHERE lot_id = ?").run(ev, actor, at, lot.id);
    audit(db, actor, 'settlement.verified', 'lot', number, { evidence: ev }, at);
    return getSettlement(db, lot.id)!;
  });
}

export function unverifyPayment(db: Db, actor: number, number: string, reason: unknown) {
  return tx(db, () => {
    const lot = requireLot(db, number);
    const st = getSettlement(db, lot.id);
    if (!st || st.status !== 'verified') throw conflict('not_verified');
    const why = text(reason, 'reason', 500);
    if (!why) throw badRequest('reason_required');
    db.prepare("UPDATE settlements SET status = 'pending', evidence = NULL, verified_by = NULL, verified_at = NULL, version = version + 1 WHERE lot_id = ?").run(lot.id);
    audit(db, actor, 'settlement.unverified', 'lot', number, { reason: why, previousEvidence: st.evidence });
    return getSettlement(db, lot.id)!;
  });
}

export function recordHandover(db: Db, actor: number, number: string, kind: unknown, note: unknown) {
  return tx(db, () => {
    const lot = requireLot(db, number);
    const st = getSettlement(db, lot.id);
    if (!st) throw conflict('no_pledge');
    if (st.status === 'pending') throw new HttpError(409, 'payment_not_verified');
    if (st.status === 'handed_over') throw conflict('already_handed_over');
    if (kind !== 'physical' && kind !== 'service_intro') throw badRequest('invalid_handover_kind');
    const n = text(note, 'note', 2000);
    const at = new Date().toISOString();
    db.prepare("UPDATE settlements SET status = 'handed_over', handover_kind = ?, handover_note = ?, handover_by = ?, handover_at = ?, version = version + 1 WHERE lot_id = ?").run(kind, n, actor, at, lot.id);
    audit(db, actor, 'settlement.handed_over', 'lot', number, { kind, note: n }, at);
    return getSettlement(db, lot.id)!;
  });
}
