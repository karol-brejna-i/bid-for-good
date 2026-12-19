import type { Db } from '../db/index.ts';
import { sha256, token } from './crypto.ts';
import { getUser, rolesOf, type Role, type UserRow } from './users.ts';

export const SESSION_COOKIE = 'auction_session';
export type SessionMethod = 'email_link' | 'email_code' | 'oidc' | 'seed';

export interface SessionInfo {
  user: UserRow;
  roles: Role[];
  csrf: string;
  idHash: string;
  method: SessionMethod;
}

export function createSession(db: Db, userId: number, method: SessionMethod, ttlHours: number): { token: string; csrf: string; expiresAt: string } {
  const t = token();
  const csrf = token(18);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlHours * 3600_000).toISOString();
  db.prepare('INSERT INTO sessions (id_hash, user_id, csrf, method, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    sha256(t), userId, csrf, method, now.toISOString(), expiresAt,
  );
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now.toISOString(), userId);
  return { token: t, csrf, expiresAt };
}

export function readSession(db: Db, rawToken: string | undefined): SessionInfo | null {
  if (!rawToken || rawToken.length > 100) return null;
  const idHash = sha256(rawToken);
  const row = db.prepare('SELECT * FROM sessions WHERE id_hash = ?').get(idHash) as
    | { user_id: number; csrf: string; expires_at: string; revoked_at: string | null; method: SessionMethod }
    | undefined;
  if (!row || row.revoked_at || Date.parse(row.expires_at) <= Date.now()) return null;
  const user = getUser(db, row.user_id);
  if (!user) return null;
  return { user, roles: rolesOf(db, user.id), csrf: row.csrf, idHash, method: row.method };
}

export function revokeSession(db: Db, idHash: string): void {
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND revoked_at IS NULL').run(new Date().toISOString(), idHash);
}
