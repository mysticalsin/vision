import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { planStaffAccountChange, type TransitionLog } from '@vision/core';
import type { Db } from '../client.js';
import { auditLog, sessions, shares, users } from '../schema.js';
import { auditInsertIf, type AuditEntry } from './audit.js';

const accountLog: TransitionLog = (event, data) => {
  console.warn(event, data);
};

export async function listUsers(db: Db, f: { limit: number; cursor?: { at: number; id: string } }) {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(
      f.cursor
        ? or(
            gt(users.createdAt, f.cursor.at),
            and(eq(users.createdAt, f.cursor.at), gt(users.id, f.cursor.id)),
          )
        : undefined,
    )
    .orderBy(asc(users.createdAt), asc(users.id))
    .limit(f.limit + 1);
  const items = rows.slice(0, f.limit);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: rows.length > f.limit && last ? { at: last.createdAt, id: last.id } : null,
  };
}

export interface UserChange {
  role?: 'admin' | 'member';
  /** true disables (ends every session, revokes the user's live screenings); false re-enables. */
  disabled?: boolean;
}

/**
 * Applies a role and/or enabled change. Demoting or disabling an active admin is refused (resolves
 * `last_admin`) unless another active admin exists; the rule is evaluated inside the UPDATE, so two admins
 * demoting each other at once cannot leave the system without one. Disabling also revokes every live screening
 * of the user, each with the audit row `revokeAudit(shareId)` builds; enabling again does not restore them.
 */
export async function changeUser(
  db: Db,
  target: { id: string; role: 'admin' | 'member'; disabledAt: number | null },
  change: UserChange,
  at: number,
  audits: AuditEntry[],
  revokeAudit: (shareId: string) => AuditEntry,
): Promise<'ok' | 'last_admin'> {
  const set: Partial<typeof users.$inferInsert> = {};
  if (change.role !== undefined) set.role = change.role;
  if (change.disabled !== undefined)
    set.disabledAt = change.disabled ? (target.disabledAt ?? at) : null;

  const plan = planStaffAccountChange({ role: target.role, disabledAt: target.disabledAt }, change);
  if (!plan.ok) {
    accountLog('state.illegal', {
      machine: plan.rejected.machine,
      from: plan.rejected.from,
      event: plan.rejected.event,
      reason: plan.rejected.reason,
    });
    return 'last_admin';
  }
  // The predicate stays inside the UPDATE. Two admins demoting each other still cannot both pass.
  const needsAnotherAdmin: SQL | undefined = plan.requiresAnotherAdmin
    ? sql`EXISTS (SELECT 1 FROM users other WHERE other.role = 'admin' AND other.disabled_at IS NULL AND other.id <> ${target.id})`
    : undefined;
  const disabling = plan.effects.includes('deleteSessions');

  // The audit rows and the session cleanup carry the same rule as the UPDATE (which only touches `target`, so
  // the rule reads the same before and after it): they exist only if the change applies.
  const precondition = sql`EXISTS (SELECT 1 FROM users WHERE id = ${target.id}) AND ${needsAnotherAdmin ?? sql`1 = 1`}`;
  const liveShares = disabling
    ? await db
        .select({ id: shares.id })
        .from(shares)
        .where(and(eq(shares.createdBy, target.id), isNull(shares.revokedAt)))
    : [];
  const [moved] = await db.batch([
    db
      .update(users)
      .set(set)
      .where(and(eq(users.id, target.id), needsAnotherAdmin))
      .returning({ id: users.id }),
    ...(disabling
      ? [db.delete(sessions).where(and(eq(sessions.userId, target.id), precondition))]
      : []),
    ...audits.map((a) => auditInsertIf(db, a, precondition)),
    // Audit rows first: they stand only while the share is still live. A share created after the read above is
    // still revoked by the UPDATE (it matches on the creator), just without its own row.
    ...liveShares.map(({ id }) =>
      auditInsertIf(
        db,
        revokeAudit(id),
        sql`${precondition} AND EXISTS (SELECT 1 FROM shares WHERE id = ${id} AND revoked_at IS NULL)`,
      ),
    ),
    ...(disabling
      ? [
          db
            .update(shares)
            .set({ revokedAt: at })
            .where(
              and(eq(shares.createdBy, target.id), isNull(shares.revokedAt), sql`${precondition}`),
            ),
        ]
      : []),
  ]);
  return moved.length > 0 ? 'ok' : 'last_admin';
}

/** `share.` matches every action of that group; `%`, `_` and the escape character in the prefix are literal. */
const prefixLike = (prefix: string) => `${prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export async function listAudit(
  db: Db,
  f: {
    limit: number;
    cursor?: { at: number; id: string };
    action?: string | undefined;
    prefix?: string | undefined;
    actorId?: string | undefined;
    from?: number | undefined;
    to?: number | undefined;
    targetType?: string | undefined;
    targetId?: string | undefined;
  },
) {
  const where = and(
    f.action ? eq(auditLog.action, f.action) : undefined,
    f.prefix ? sql`${auditLog.action} LIKE ${prefixLike(f.prefix)} ESCAPE '\\'` : undefined,
    f.actorId ? eq(auditLog.actorId, f.actorId) : undefined,
    f.from === undefined ? undefined : gte(auditLog.createdAt, f.from),
    f.to === undefined ? undefined : lte(auditLog.createdAt, f.to),
    f.targetType ? eq(auditLog.targetType, f.targetType) : undefined,
    f.targetId ? eq(auditLog.targetId, f.targetId) : undefined,
    f.cursor
      ? or(
          lt(auditLog.createdAt, f.cursor.at),
          and(eq(auditLog.createdAt, f.cursor.at), lt(auditLog.id, f.cursor.id)),
        )
      : undefined,
  );
  const rows = await db
    .select({
      ...getTableColumns(auditLog),
      actorName: sql<string | null>`COALESCE(${users.name}, ${users.email})`,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .where(where)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(f.limit + 1);
  const items = rows.slice(0, f.limit);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: rows.length > f.limit && last ? { at: last.createdAt, id: last.id } : null,
  };
}
