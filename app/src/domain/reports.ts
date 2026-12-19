import type { Db } from '../db/index.ts';

export function totals(db: Db) {
  const one = <T>(sql: string) => db.prepare(sql).get() as T;
  const lots = one<{ confirmed: number; drafts: number; withdrawn: number }>(
    "SELECT SUM(status = 'confirmed') AS confirmed, SUM(status = 'draft') AS drafts, SUM(status = 'withdrawn') AS withdrawn FROM lots");
  const res = one<{ sold: number; unsold: number; pledged: number }>(
    "SELECT COALESCE(SUM(r.outcome = 'sold'), 0) AS sold, COALESCE(SUM(r.outcome = 'unsold'), 0) AS unsold, COALESCE(SUM(CASE WHEN r.outcome = 'sold' THEN r.pledge_grosz END), 0) AS pledged FROM results r JOIN lots l ON l.id = r.lot_id WHERE l.status = 'confirmed'");
  const st = one<{ pending: number; pendingGrosz: number; verified: number; verifiedGrosz: number; handed: number }>(
    `SELECT COALESCE(SUM(s.status = 'pending'), 0) AS pending, COALESCE(SUM(CASE WHEN s.status = 'pending' THEN r.pledge_grosz END), 0) AS pendingGrosz,
       COALESCE(SUM(s.status IN ('verified', 'handed_over')), 0) AS verified, COALESCE(SUM(CASE WHEN s.status IN ('verified', 'handed_over') THEN r.pledge_grosz END), 0) AS verifiedGrosz,
       COALESCE(SUM(s.status = 'handed_over'), 0) AS handed
     FROM settlements s JOIN results r ON r.lot_id = s.lot_id`);
  const participants = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (SELECT user_id FROM bids UNION SELECT user_id FROM participation UNION SELECT winner_user_id FROM results WHERE winner_user_id IS NOT NULL)`).n;
  const bids = one<{ n: number }>('SELECT COUNT(*) AS n FROM bids').n;
  return {
    confirmedLots: lots.confirmed ?? 0, draftLots: lots.drafts ?? 0, withdrawnLots: lots.withdrawn ?? 0,
    soldLots: res.sold, unsoldLots: res.unsold, awaitingResult: (lots.confirmed ?? 0) - res.sold - res.unsold,
    pledgedGrosz: res.pledged, verifiedGrosz: st.verifiedGrosz, pendingSettlements: st.pending, pendingGrosz: st.pendingGrosz,
    verifiedSettlements: st.verified, handedOver: st.handed, uniqueParticipants: participants, onlineBids: bids,
  };
}

export type PersonRole = 'online_bidder' | 'in_person_bidder' | 'winner' | 'donor' | 'organizer';
export interface PersonRow { name: string; email: string; employeeId: string; roles: PersonRole[]; firstAt: string; lots: string[] }

/** One row per person (deduplicated by email) with every role they had and the first qualifying timestamp. */
export function people(db: Db): PersonRow[] {
  const map = new Map<string, PersonRow>();
  const add = (email: string | null, name: string | null, employeeId: string | null, role: PersonRole, at: string | null, lot?: string) => {
    if (!email) return;
    const key = email.toLowerCase();
    let p = map.get(key);
    if (!p) { p = { name: name ?? '', email: key, employeeId: employeeId ?? '', roles: [], firstAt: at ?? '', lots: [] }; map.set(key, p); }
    if (!p.name && name) p.name = name;
    if (!p.employeeId && employeeId) p.employeeId = employeeId;
    if (!p.roles.includes(role)) p.roles.push(role);
    if (at && (!p.firstAt || at < p.firstAt)) p.firstAt = at;
    if (lot && !p.lots.includes(lot)) p.lots.push(lot);
  };
  type R = { email: string; name: string; employee_id: string | null; at: string; number?: string };
  for (const r of db.prepare('SELECT u.email, u.display_name AS name, u.employee_id, MIN(b.created_at) AS at, l.number FROM bids b JOIN users u ON u.id = b.user_id JOIN lots l ON l.id = b.lot_id GROUP BY u.id, l.id').all() as unknown as R[])
    add(r.email, r.name, r.employee_id, 'online_bidder', r.at, r.number);
  for (const r of db.prepare("SELECT u.email, u.display_name AS name, u.employee_id, p.created_at AS at, l.number FROM participation p JOIN users u ON u.id = p.user_id JOIN lots l ON l.id = p.lot_id WHERE p.kind = 'in_person'").all() as unknown as R[])
    add(r.email, r.name, r.employee_id, 'in_person_bidder', r.at, r.number);
  for (const r of db.prepare("SELECT u.email, u.display_name AS name, u.employee_id, r.recorded_at AS at, l.number FROM results r JOIN users u ON u.id = r.winner_user_id JOIN lots l ON l.id = r.lot_id WHERE r.outcome = 'sold'").all() as unknown as R[])
    add(r.email, r.name, r.employee_id, 'winner', r.at, r.number);
  for (const r of db.prepare("SELECT COALESCE(u.email, l.donor_email) AS email, COALESCE(NULLIF(u.display_name, ''), l.donor_name) AS name, u.employee_id, l.created_at AS at, l.number FROM lots l LEFT JOIN users u ON u.id = l.donor_user_id WHERE l.status <> 'withdrawn' AND (l.donor_user_id IS NOT NULL OR l.donor_email IS NOT NULL)").all() as unknown as R[])
    add(r.email, r.name, r.employee_id, 'donor', r.at, r.number);
  for (const r of db.prepare("SELECT u.email, u.display_name AS name, u.employee_id, MIN(ur.granted_at) AS at FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role = 'organizer' GROUP BY u.id").all() as unknown as R[])
    add(r.email, r.name, r.employee_id, 'organizer', r.at);
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl') || a.email.localeCompare(b.email));
}
