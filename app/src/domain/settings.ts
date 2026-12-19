import type { Db } from '../db/index.ts';
import type { Config } from '../config.ts';

export type WindowState = 'scheduled' | 'paused' | 'closed';
export interface AuctionSettings {
  opensAt: string; // ISO UTC
  canteenClosesAt: string; // ISO UTC: scheduled online close of canteen lots (<= closesAt)
  closesAt: string; // ISO UTC: scheduled online close of online-only lots, and of the whole window
  state: WindowState; // 'closed' means everything is closed
  canteenClosedAt: string | null; // set once canteen lots are closed (scheduled, manual, or with everything)
  canteenClosedReason: 'scheduled' | 'manual' | null;
  closedAt: string | null;
  closedReason: 'scheduled' | 'manual' | null;
  closedBy: number | null;
  openingGrosz: number;
  incrementGrosz: number;
}

const KEYS = {
  opensAt: 'window.opens_at',
  closesAt: 'window.closes_at',
  canteenClosesAt: 'window.canteen_closes_at',
  canteenClosedAt: 'window.canteen_closed_at',
  canteenClosedReason: 'window.canteen_closed_reason',
  state: 'window.state',
  closedAt: 'window.closed_at',
  closedReason: 'window.closed_reason',
  closedBy: 'window.closed_by',
  openingGrosz: 'pricing.opening_grosz',
  incrementGrosz: 'pricing.increment_grosz',
} as const;

export function getSetting(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}
export function setSetting(db: Db, key: string, value: string, by: number | null, at = new Date().toISOString()): void {
  db.prepare(
    'INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
  ).run(key, value, at, by);
}

/** Inserts config defaults for any missing auction setting. */
export function ensureAuctionSettings(db: Db, cfg: Config): void {
  const defaults: Record<string, string> = {
    [KEYS.opensAt]: new Date(cfg.defaults.opensAt).toISOString(),
    [KEYS.closesAt]: new Date(cfg.defaults.closesAt).toISOString(),
    [KEYS.state]: 'scheduled',
    [KEYS.openingGrosz]: String(Math.round(cfg.defaults.openingPricePln * 100)),
    [KEYS.incrementGrosz]: String(Math.round(cfg.defaults.incrementPln * 100)),
  };
  for (const [k, v] of Object.entries(defaults)) {
    if (getSetting(db, k) === null) setSetting(db, k, v, null);
  }
  // The canteen close never falls after the online close (databases from before per-lot close have only closes_at).
  if (getSetting(db, KEYS.canteenClosesAt) === null) {
    const closes = getSetting(db, KEYS.closesAt)!;
    const want = new Date(cfg.defaults.canteenClosesAt).toISOString();
    setSetting(db, KEYS.canteenClosesAt, Date.parse(want) <= Date.parse(closes) ? want : closes, null);
  }
}

export function readAuctionSettings(db: Db): AuctionSettings {
  const g = (k: string) => getSetting(db, k);
  const closedBy = g(KEYS.closedBy);
  return {
    opensAt: g(KEYS.opensAt) ?? '',
    canteenClosesAt: g(KEYS.canteenClosesAt) ?? g(KEYS.closesAt) ?? '',
    closesAt: g(KEYS.closesAt) ?? '',
    state: (g(KEYS.state) ?? 'scheduled') as WindowState,
    canteenClosedAt: g(KEYS.canteenClosedAt),
    canteenClosedReason: g(KEYS.canteenClosedReason) as AuctionSettings['canteenClosedReason'],
    closedAt: g(KEYS.closedAt),
    closedReason: g(KEYS.closedReason) as AuctionSettings['closedReason'],
    closedBy: closedBy ? Number(closedBy) : null,
    openingGrosz: Number(g(KEYS.openingGrosz) ?? 5000),
    incrementGrosz: Number(g(KEYS.incrementGrosz) ?? 1000),
  };
}

export const SETTING_KEYS = KEYS;
