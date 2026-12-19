// The online bidding window with per-lot close: a small state machine plus two scheduled cutoffs.
//   scheduled --pause--> paused --resume--> scheduled      (reversible; applies to all lots)
//   canteen close (manual scope 'canteen', or now >= canteenClosesAt): canteen lots (stage, paper) close
//     and their handoff amounts freeze; online-only lots keep going.
//   close (manual scope 'all', or now >= closesAt) --> closed (final): everything closes; the canteen too.
// The effective phase adds the clock: before_open | open | paused | closed, per channel.
// The auction-wide `phase` is the online-only channel's phase (it closes last); `canteenPhase` is the canteen's.
import type { Db } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { audit } from './audit.ts';
import { conflict, badRequest } from './errors.ts';
import { readAuctionSettings, setSetting, SETTING_KEYS as K, type AuctionSettings } from './settings.ts';
import { snapshotHandoff } from './lots.ts';

export type Phase = 'before_open' | 'open' | 'paused' | 'closed';
export type Channel = 'online' | 'canteen';
export type CloseScope = 'canteen' | 'all';

/** Phase of one channel. Without a channel: the online-only channel, i.e. the window as a whole. */
export function phaseOf(s: AuctionSettings, now: Date, channel: Channel = 'online'): Phase {
  const t = now.getTime();
  if (s.state === 'closed') return 'closed';
  if (t >= Date.parse(s.closesAt)) return 'closed';
  if (channel === 'canteen' && (s.canteenClosedAt !== null || t >= Date.parse(s.canteenClosesAt))) return 'closed';
  if (s.state === 'paused') return 'paused';
  if (t < Date.parse(s.opensAt)) return 'before_open';
  return 'open';
}

/** Phase of a lot, from its channel. */
export function lotPhase(lot: { channel: Channel }, s: AuctionSettings, now = new Date()): Phase {
  return phaseOf(s, now, lot.channel);
}

/** When a lot's online bidding closes (or closed): the actual close if it happened, else the scheduled one. */
export function lotClosesAt(lot: { channel: Channel }, s: AuctionSettings): string {
  if (lot.channel === 'canteen') return s.canteenClosedAt ?? (s.state === 'closed' ? s.closedAt : null) ?? s.canteenClosesAt;
  return (s.state === 'closed' ? s.closedAt : null) ?? s.closesAt;
}

function closeCanteen(db: Db, at: string, reason: 'scheduled' | 'manual', actor: number | null, writtenAt: string) {
  setSetting(db, K.canteenClosedAt, at, actor, writtenAt);
  setSetting(db, K.canteenClosedReason, reason, actor, writtenAt);
  const lots = snapshotHandoff(db, at, 'canteen');
  audit(db, actor, 'window.canteen_closed', 'window', null, { reason, at, lots }, writtenAt);
}

/**
 * Records scheduled cutoffs that have passed (at their scheduled time) and freezes the matching
 * handoff amounts: the canteen cutoff for canteen lots, the final cutoff for everything else.
 */
export function materializeScheduledClose(db: Db, now: Date): boolean {
  const due = (s: AuctionSettings) =>
    s.state !== 'closed' && (now.getTime() >= Date.parse(s.closesAt) || (s.canteenClosedAt === null && now.getTime() >= Date.parse(s.canteenClosesAt)));
  if (!due(readAuctionSettings(db))) return false;
  return tx(db, () => {
    const s = readAuctionSettings(db);
    if (!due(s)) return false;
    const at = new Date().toISOString();
    if (s.canteenClosedAt === null && now.getTime() >= Date.parse(s.canteenClosesAt)) closeCanteen(db, s.canteenClosesAt, 'scheduled', null, at);
    if (now.getTime() >= Date.parse(s.closesAt)) {
      if (readAuctionSettings(db).canteenClosedAt === null) closeCanteen(db, s.closesAt, 'scheduled', null, at);
      setSetting(db, K.state, 'closed', null, at);
      setSetting(db, K.closedAt, s.closesAt, null, at);
      setSetting(db, K.closedReason, 'scheduled', null, at);
      const lots = snapshotHandoff(db, s.closesAt, 'online');
      audit(db, null, 'window.closed', 'window', null, { reason: 'scheduled', closesAt: s.closesAt, lots }, at);
    }
    return true;
  });
}

export function currentPhase(db: Db, now = new Date()): { phase: Phase; canteenPhase: Phase; settings: AuctionSettings } {
  materializeScheduledClose(db, now);
  const settings = readAuctionSettings(db);
  return { phase: phaseOf(settings, now), canteenPhase: phaseOf(settings, now, 'canteen'), settings };
}

/** Manual close. 'canteen' closes canteen lots now; 'all' (the default) closes everything. Both are final. */
export function closeNow(db: Db, actor: number, scope: unknown = 'all'): AuctionSettings {
  if (scope !== 'canteen' && scope !== 'all') throw badRequest('invalid_scope');
  return tx(db, () => {
    const now = new Date();
    materializeScheduledClose(db, now);
    const s = readAuctionSettings(db);
    if (s.state === 'closed') throw conflict('window_already_closed');
    const at = now.toISOString();
    if (scope === 'canteen') {
      if (s.canteenClosedAt !== null) throw conflict('canteen_already_closed');
      closeCanteen(db, at, 'manual', actor, at);
      return readAuctionSettings(db);
    }
    if (s.canteenClosedAt === null) closeCanteen(db, at, 'manual', actor, at);
    setSetting(db, K.state, 'closed', actor, at);
    setSetting(db, K.closedAt, at, actor, at);
    setSetting(db, K.closedReason, 'manual', actor, at);
    setSetting(db, K.closedBy, String(actor), actor, at);
    const lots = snapshotHandoff(db, at, 'online');
    audit(db, actor, 'window.closed', 'window', null, { reason: 'manual', lots }, at);
    return readAuctionSettings(db);
  });
}

export function pause(db: Db, actor: number): AuctionSettings {
  return tx(db, () => {
    const { phase } = currentPhase(db);
    if (phase === 'closed') throw conflict('window_closed');
    if (phase === 'paused') throw conflict('window_already_paused');
    setSetting(db, K.state, 'paused', actor);
    audit(db, actor, 'window.paused', 'window', null);
    return readAuctionSettings(db);
  });
}

export function resume(db: Db, actor: number): AuctionSettings {
  return tx(db, () => {
    const { phase } = currentPhase(db);
    if (phase !== 'paused') throw conflict('window_not_paused');
    setSetting(db, K.state, 'scheduled', actor);
    audit(db, actor, 'window.resumed', 'window', null);
    return readAuctionSettings(db);
  });
}

/**
 * Schedule and prices. Validation: opensAt < canteenClosesAt <= closesAt. Moving only closesAt before the
 * canteen close pulls the canteen close along (one-field clients keep working). A close that already
 * happened can't be moved.
 */
export function setSchedule(
  db: Db,
  actor: number,
  input: { opensAt?: unknown; canteenClosesAt?: unknown; closesAt?: unknown; openingPricePln?: unknown; incrementPln?: unknown },
): AuctionSettings {
  return tx(db, () => {
    const { phase, settings } = currentPhase(db);
    const changes: Record<string, unknown> = {};
    const parseDate = (v: unknown, field: string) => {
      if (typeof v !== 'string' || Number.isNaN(Date.parse(v)) || !/[zZ]|[+-]\d\d:\d\d$/.test(v)) throw badRequest('invalid_datetime', { field });
      return new Date(v).toISOString();
    };
    const opensAt = input.opensAt !== undefined ? parseDate(input.opensAt, 'opensAt') : settings.opensAt;
    const closesAt = input.closesAt !== undefined ? parseDate(input.closesAt, 'closesAt') : settings.closesAt;
    let canteenClosesAt = input.canteenClosesAt !== undefined ? parseDate(input.canteenClosesAt, 'canteenClosesAt') : settings.canteenClosesAt;
    const timesGiven = input.opensAt !== undefined || input.closesAt !== undefined || input.canteenClosesAt !== undefined;
    if (timesGiven && phase === 'closed') throw conflict('window_closed');
    if (input.canteenClosesAt === undefined && settings.canteenClosedAt === null && Date.parse(closesAt) < Date.parse(canteenClosesAt)) canteenClosesAt = closesAt;
    if (canteenClosesAt !== settings.canteenClosesAt && settings.canteenClosedAt !== null) throw conflict('canteen_closed');
    if (Date.parse(closesAt) <= Date.parse(opensAt) || Date.parse(canteenClosesAt) <= Date.parse(opensAt)) throw badRequest('closes_before_opens');
    if (Date.parse(canteenClosesAt) > Date.parse(closesAt)) throw badRequest('canteen_close_after_online_close');
    if (opensAt !== settings.opensAt) { setSetting(db, K.opensAt, opensAt, actor); changes.opensAt = opensAt; }
    if (canteenClosesAt !== settings.canteenClosesAt) { setSetting(db, K.canteenClosesAt, canteenClosesAt, actor); changes.canteenClosesAt = canteenClosesAt; }
    if (closesAt !== settings.closesAt) { setSetting(db, K.closesAt, closesAt, actor); changes.closesAt = closesAt; }
    const pln = (v: unknown, field: string) => {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 100000) throw badRequest('invalid_amount', { field });
      return v * 100;
    };
    if (input.openingPricePln !== undefined || input.incrementPln !== undefined) {
      // Pricing is frozen once any bid exists, so accepted bids never become retroactively invalid.
      const bids = (db.prepare('SELECT COUNT(*) AS n FROM bids').get() as { n: number }).n;
      if (bids > 0) throw conflict('pricing_locked_after_first_bid');
      if (input.openingPricePln !== undefined) { const g = pln(input.openingPricePln, 'openingPricePln'); setSetting(db, K.openingGrosz, String(g), actor); changes.openingGrosz = g; }
      if (input.incrementPln !== undefined) { const g = pln(input.incrementPln, 'incrementPln'); setSetting(db, K.incrementGrosz, String(g), actor); changes.incrementGrosz = g; }
    }
    if (Object.keys(changes).length) audit(db, actor, 'window.schedule_changed', 'window', null, { before: settings, changes });
    materializeScheduledClose(db, new Date());
    return readAuctionSettings(db);
  });
}
