import type { Db } from '../db/index.ts';

export function audit(
  db: Db,
  actorUserId: number | null,
  action: string,
  entity: string,
  entityId: string | number | null,
  data: Record<string, unknown> = {},
  at = new Date().toISOString(),
): void {
  db.prepare('INSERT INTO audit_log (at, actor_user_id, action, entity, entity_id, data) VALUES (?, ?, ?, ?, ?, ?)').run(
    at,
    actorUserId,
    action,
    entity,
    entityId === null ? null : String(entityId),
    JSON.stringify(data),
  );
}
