import type { Db } from '../db/index.ts';
import { audit } from '../domain/audit.ts';

export interface UserRow {
  id: number;
  email: string;
  display_name: string;
  employee_id: string | null;
  locale: 'pl' | 'en';
  synthetic: number;
  created_at: string;
  last_login_at: string | null;
  contact: number;
}
export type Role = 'organizer' | 'owner';

export function findUserByEmail(db: Db, email: string): UserRow | null {
  return (db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined) ?? null;
}
export function getUser(db: Db, id: number): UserRow | null {
  return (db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined) ?? null;
}
/** Name guess from the mailbox: "anna.nowak@x" -> "Anna Nowak". The user can be renamed by an organizer. */
export function nameFromEmail(email: string): string {
  return email
    .split('@')[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(' ');
}
export function upsertUser(db: Db, email: string, displayName?: string, extra: { synthetic?: boolean; employeeId?: string | null } = {}): UserRow {
  const existing = findUserByEmail(db, email);
  if (existing) {
    if (displayName && !existing.display_name) db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, existing.id);
    return getUser(db, existing.id)!;
  }
  const r = db
    .prepare('INSERT INTO users (email, display_name, employee_id, synthetic, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(email, displayName || nameFromEmail(email), extra.employeeId ?? null, extra.synthetic ? 1 : 0, new Date().toISOString());
  return getUser(db, Number(r.lastInsertRowid))!;
}
export function rolesOf(db: Db, userId: number): Role[] {
  return (db.prepare('SELECT role FROM user_roles WHERE user_id = ? ORDER BY role').all(userId) as { role: Role }[]).map((r) => r.role);
}
export function grantRole(db: Db, userId: number, role: Role, by: number | null): void {
  const r = db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role, granted_by, granted_at) VALUES (?, ?, ?, ?)').run(userId, role, by, new Date().toISOString());
  if (r.changes) audit(db, by, 'role.granted', 'user', userId, { role });
}
export function revokeRole(db: Db, userId: number, role: Role, by: number): void {
  const r = db.prepare('DELETE FROM user_roles WHERE user_id = ? AND role = ?').run(userId, role);
  if (r.changes) audit(db, by, 'role.revoked', 'user', userId, { role });
}
