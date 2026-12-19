// Guards for running maintenance on the live instance.
import type { Db } from '../db/index.ts';

/** Bids placed by real (non-synthetic) accounts. Once any exists, a production reset needs --force. */
export function realBidCount(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM bids b JOIN users u ON u.id = b.user_id WHERE u.synthetic = 0').get() as { n: number }).n;
}

export type ResetDecision = { ok: true } | { ok: false; reason: string };

/** Decides whether a keep-lots activity reset may run. Development and test always may. */
export function mayResetActivity(env: string, flags: { production: boolean; force: boolean }, realBids: number): ResetDecision {
  if (env !== 'production') return { ok: true };
  if (!flags.production) return { ok: false, reason: 'Production: pass --production to confirm you mean the live instance.' };
  if (realBids > 0 && !flags.force) return { ok: false, reason: realBids + ' bid(s) by real accounts exist. Pass --force to clear them anyway (a backup is taken first).' };
  return { ok: true };
}
