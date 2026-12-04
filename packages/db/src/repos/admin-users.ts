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
import { ROLE_IDS, newId } from '@vision/core';
import type { Db } from '../client.js';
import {
  auditLog,
  notifications,
  otpChallenges,
  sessions,
  shares,
  userRoles,
  users,
} from '../schema.js';
import { actualAdminSql, guardHeldSql, abortBatch } from './access.js';
import { auditInsert, auditInsertIf, auditInsertIfId, type AuditEntry } from './audit.js';

export async function listUsers(db: Db, f: { limit: number; cursor?: { at: number; id: string } }) {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      jobTitle: users.jobTitle,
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
 * Role rows that follow a legacy admin/member change. `held` is the guard row written at the start of the
 * batch, so these statements do not re-read role rows the batch itself is about to replace.
 */
function legacyRoleStatements(
  db: Db,
  userId: string,
  role: 'admin' | 'member',
  grantedBy: string,
  at: number,
  held: SQL,
) {
  if (role === 'admin') {
    return [
      db.insert(userRoles).select(
        sql`SELECT ${userId}, ${ROLE_IDS.admin}, ${grantedBy}, ${at}
            WHERE ${held}
              AND NOT EXISTS (
                SELECT 1 FROM user_roles WHERE user_id = ${userId} AND role_id = ${ROLE_IDS.admin}
              )`,
      ),
    ];
  }
  return [
    db.delete(userRoles).where(
      and(
        eq(userRoles.userId, userId),
        sql`${userRoles.roleId} IN (
          SELECT role_id FROM role_sections WHERE section IN ('access.admin', 'platform.admin')
        )`,
        held,
      ),
    ),
    db.insert(userRoles).select(
      sql`SELECT ${userId}, ${ROLE_IDS.manager}, ${grantedBy}, ${at}
          WHERE ${held}
            AND NOT EXISTS (
              SELECT 1 FROM user_roles WHERE user_id = ${userId} AND role_id = ${ROLE_IDS.manager}
            )`,
    ),
  ];
}

/**
 * Applies a role and/or enabled change. Demoting or disabling an active admin is refused (resolves
 * `last_admin`) unless another active admin exists; the rule is evaluated inside the UPDATE, so two admins
 * demoting each other at once cannot leave the system without one. Disabling also revokes every live screening
 * of the user, each with the audit row `revokeAudit(shareId)` builds; enabling again does not restore them.
 * A role change and its user_roles rows are in the same batch as that check and the audit rows.
 */
export async function changeUser(
  db: Db,
  target: { id: string; role: 'admin' | 'member'; disabledAt: number | null; email: string },
  change: UserChange,
  at: number,
  grantedBy: string,
  bootstrapEmail: string,
  audits: AuditEntry[],
  revokeAudit: (shareId: string) => AuditEntry,
): Promise<'ok' | 'last_admin' | 'forbidden' | 'protected'> {
  const set: Partial<typeof users.$inferInsert> = {};
  if (change.role !== undefined) set.role = change.role;
  if (change.disabled !== undefined)
    set.disabledAt = change.disabled ? (target.disabledAt ?? at) : null;

  const removingAdmin = change.disabled === true || change.role === 'member';
  const activeAdmin = sql`EXISTS (
    SELECT 1 FROM users u
    WHERE u.id = ${target.id}
      AND u.disabled_at IS NULL
      AND (
        u.role = 'admin'
        OR EXISTS (
          SELECT 1 FROM user_roles ur
          WHERE ur.user_id = u.id AND ur.role_id = ${ROLE_IDS.admin}
        )
      )
  )`;
  const anotherAdmin = sql`EXISTS (
    SELECT 1 FROM users other
    WHERE other.id <> ${target.id}
      AND other.disabled_at IS NULL
      AND (
        other.role = 'admin'
        OR EXISTS (
          SELECT 1 FROM user_roles ur
          WHERE ur.user_id = other.id AND ur.role_id = ${ROLE_IDS.admin}
        )
      )
  )`;
  const privilege = sql`
    (${change.role !== 'admin'} OR (${actualAdminSql(grantedBy, bootstrapEmail)} AND ${target.id} <> ${grantedBy}))
    AND (
      ${change.disabled !== true}
      OR (
        NOT EXISTS (SELECT 1 FROM users u WHERE u.id = ${target.id} AND u.email = ${bootstrapEmail})
        AND (
          NOT EXISTS (
            SELECT 1 FROM user_roles ur
            JOIN role_sections rs ON rs.role_id = ur.role_id
            WHERE ur.user_id = ${target.id}
              AND rs.section IN ('platform.admin', 'access.admin')
          )
          OR EXISTS (
            SELECT 1 FROM user_roles ur
            JOIN role_sections rs ON rs.role_id = ur.role_id
            WHERE ur.user_id = ${grantedBy} AND rs.section = 'access.admin'
          )
        )
      )
    )
    AND (
      ${change.role === undefined}
      OR EXISTS (
        SELECT 1 FROM user_roles ur
        JOIN role_sections rs ON rs.role_id = ur.role_id
        WHERE ur.user_id = ${grantedBy} AND rs.section = 'access.admin'
      )
    )
    AND (
      ${removingAdmin ? sql`0` : sql`1`} = 1
      OR NOT ${activeAdmin}
      OR ${anotherAdmin}
    )
    AND (
      ${removingAdmin ? sql`0` : sql`1`} = 1
      OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = ${target.id} AND u.email = ${bootstrapEmail})
    )
  `;
  const precondition = sql`EXISTS (SELECT 1 FROM users WHERE id = ${target.id}) AND ${privilege}`;
  const roleChanged = change.role !== undefined && change.role !== target.role;
  const liveShares = change.disabled
    ? await db
        .select({ id: shares.id })
        .from(shares)
        .where(and(eq(shares.createdBy, target.id), isNull(shares.revokedAt)))
    : [];
  const token = newId(at);
  const held = guardHeldSql(token);
  const primary = audits[0];
  const gate: SQL = primary ? held : precondition;
  const statements = [
    ...(primary ? [auditInsertIfId(db, token, primary, precondition)] : []),
    ...audits.slice(1).map((entry) => auditInsertIf(db, entry, held)),
    ...liveShares.map(({ id }) =>
      auditInsertIf(
        db,
        revokeAudit(id),
        sql`${held} AND EXISTS (SELECT 1 FROM shares WHERE id = ${id} AND revoked_at IS NULL)`,
      ),
    ),
    db
      .update(users)
      .set(set)
      .where(and(eq(users.id, target.id), gate)),
    ...(change.disabled
      ? [db.delete(sessions).where(and(eq(sessions.userId, target.id), gate))]
      : []),
    ...(change.disabled
      ? [
          db
            .update(shares)
            .set({ revokedAt: at })
            .where(and(eq(shares.createdBy, target.id), isNull(shares.revokedAt), gate)),
        ]
      : []),
    ...(roleChanged && change.role && primary
      ? legacyRoleStatements(db, target.id, change.role, grantedBy, at, held)
      : []),
    ...(primary
      ? [
          abortBatch(
            db,
            token,
            sql`${change.role !== undefined ? sql`(SELECT role FROM users WHERE id = ${target.id}) != ${change.role}` : sql`0`}
              OR ${change.disabled === true ? sql`(SELECT disabled_at FROM users WHERE id = ${target.id}) IS NULL` : sql`0`}
              OR ${change.disabled === false ? sql`(SELECT disabled_at FROM users WHERE id = ${target.id}) IS NOT NULL` : sql`0`}
              OR ${
                change.role === 'member'
                  ? sql`NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id = ${target.id} AND role_id = ${ROLE_IDS.manager})
                    OR EXISTS (
                      SELECT 1 FROM user_roles ur
                      JOIN role_sections rs ON rs.role_id = ur.role_id
                      WHERE ur.user_id = ${target.id}
                        AND rs.section IN ('access.admin', 'platform.admin')
                      )`
                  : sql`0`
              }
              OR ${
                change.role === 'admin'
                  ? sql`NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id = ${target.id} AND role_id = ${ROLE_IDS.admin})`
                  : sql`0`
              }`,
          ),
        ]
      : []),
  ] as unknown as Parameters<Db['batch']>[0];
  await db.batch(statements);
  if (!primary) return 'ok';
  const wrote = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(eq(auditLog.id, token))
    .limit(1);
  if (wrote.length > 0) return 'ok';
  const [live] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, target.id))
    .limit(1);
  if (live?.email === bootstrapEmail && (change.role === 'member' || change.disabled === true)) {
    return change.disabled === true ? 'protected' : 'last_admin';
  }
  const [adminRule] = await db
    .select({
      ok: sql<number>`${removingAdmin ? sql`0` : sql`1`} = 1 OR NOT ${activeAdmin} OR ${anotherAdmin}`,
    })
    .from(users)
    .where(eq(users.id, target.id))
    .limit(1);
  if (adminRule && Number(adminRule.ok) !== 1) return 'last_admin';
  return 'forbidden';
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

/**
 * Replaces the address and name, and drops sessions, notifications and sign-in codes.
 * Pending upload aborts are removed by the caller after the multipart abort, not here.
 */
export async function clearPersonalData(
  db: Db,
  user: { id: string; email: string },
  audit: AuditEntry,
): Promise<void> {
  await db.batch([
    db.delete(sessions).where(eq(sessions.userId, user.id)),
    db.delete(notifications).where(eq(notifications.userId, user.id)),
    db.delete(otpChallenges).where(eq(otpChallenges.email, user.email)),
    db
      .update(users)
      .set({ email: `erased-${user.id}@erased.invalid`, name: null })
      .where(eq(users.id, user.id)),
    auditInsert(db, audit),
  ]);
}
