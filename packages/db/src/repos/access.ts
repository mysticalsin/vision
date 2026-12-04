import { and, desc, eq, isNotNull, isNull, lte, notExists, sql, type SQL } from 'drizzle-orm';
import {
  AppError,
  MAX_EXCEPTION_DAYS,
  GRANTABLE_SECTION_COUNT,
  ROLE_IDS,
  SECTIONS,
  legacyRoleFor,
  normaliseRoleSections,
  newId,
  type MappingEntry,
  type RegionMapping,
  type ScopeResult,
  type Section,
} from '@vision/core';
import type { Db } from '../client.js';
import { isUniqueViolation } from '../errors.js';
import {
  accessRegionMap,
  accessScopes,
  auditLog,
  roleSections,
  roles,
  scopeDecisions,
  scopeReviews,
  userRoles,
  users,
} from '../schema.js';
import { auditInsert, auditInsertIfId, type AuditEntry } from './audit.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RoleRecord {
  id: string;
  name: string;
  system: boolean;
  sections: string[];
  createdAt: number;
  updatedAt: number;
  createdBy: string | null;
  updatedBy: string | null;
}

export async function roleIdsForUser(db: Db, userId: string): Promise<string[]> {
  const rows = await db
    .select({ roleId: userRoles.roleId })
    .from(userRoles)
    .where(eq(userRoles.userId, userId))
    .orderBy(userRoles.roleId);
  return rows.map((row) => row.roleId);
}

export async function sectionsForUser(db: Db, userId: string): Promise<string[]> {
  const rows = await db
    .select({ section: roleSections.section })
    .from(userRoles)
    .innerJoin(roleSections, eq(roleSections.roleId, userRoles.roleId))
    .where(eq(userRoles.userId, userId));
  const held = new Set(rows.map((row) => row.section));
  return SECTIONS.filter((section) => held.has(section));
}

export async function holdsAdmin(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: userRoles.userId })
    .from(userRoles)
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(
      and(
        eq(userRoles.userId, userId),
        eq(userRoles.roleId, ROLE_IDS.admin),
        isNull(users.disabledAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function listUserIds(db: Db): Promise<string[]> {
  const rows = await db.select({ id: users.id }).from(users);
  return rows.map((row) => row.id);
}

export async function rolesForUsers(
  db: Db,
  userIds: readonly string[],
): Promise<Map<string, { id: string; name: string }[]>> {
  const grouped = new Map<string, { id: string; name: string }[]>();
  if (userIds.length === 0) return grouped;
  const rows = await db
    .select({ userId: userRoles.userId, id: roles.id, name: roles.name })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(
      sql`${userRoles.userId} IN (${sql.join(
        userIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
  for (const row of rows) {
    const list = grouped.get(row.userId) ?? [];
    list.push({ id: row.id, name: row.name });
    grouped.set(row.userId, list);
  }
  for (const list of grouped.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return grouped;
}

export async function listRoles(db: Db): Promise<RoleRecord[]> {
  const roleRows = await db.select().from(roles).orderBy(roles.name);
  const grants = await db.select().from(roleSections);
  return roleRows.map((role) => ({
    id: role.id,
    name: role.name,
    system: role.system,
    sections: SECTIONS.filter((section) =>
      grants.some((grant) => grant.roleId === role.id && grant.section === section),
    ),
    createdAt: role.createdAt,
    updatedAt: role.updatedAt,
    createdBy: role.createdBy,
    updatedBy: role.updatedBy,
  }));
}

export async function findRole(db: Db, id: string): Promise<RoleRecord | null> {
  return (await listRoles(db)).find((role) => role.id === id) ?? null;
}

/** The seeded Admin role, or the bootstrap account. A custom role with platform admin is not this. */
export async function isActualAdmin(
  db: Db,
  userId: string,
  bootstrapEmail: string,
): Promise<boolean> {
  const rows = await db.all<{ ok: number }>(
    sql`SELECT 1 AS ok WHERE ${actualAdminSql(userId, bootstrapEmail)} LIMIT 1`,
  );
  return rows.length > 0;
}

export function actualAdminSql(actorId: string, bootstrapEmail: string): SQL {
  return sql`(
    EXISTS (
      SELECT 1 FROM user_roles ur
      JOIN users u ON u.id = ur.user_id
      WHERE ur.user_id = ${actorId} AND ur.role_id = ${ROLE_IDS.admin} AND u.disabled_at IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = ${actorId} AND u.email = ${bootstrapEmail} AND u.disabled_at IS NULL
    )
  )`;
}

function actorSectionsSql(actorId: string): SQL {
  return sql`(
    SELECT rs.section FROM user_roles ur
    JOIN role_sections rs ON rs.role_id = ur.role_id
    WHERE ur.user_id = ${actorId}
  )`;
}

/** True once the batch's guard row has been written. Later statements use this instead of re-reading role rows. */
export function guardHeldSql(token: string): SQL {
  return sql`EXISTS (SELECT 1 FROM audit_log WHERE id = ${token})`;
}

/**
 * When `bad` is true, inserts a second copy of the guard row. The primary-key failure aborts the batch
 * and rolls back every statement in it. When `bad` is false the select matches nothing and this is a no-op.
 */
export function abortBatch(db: Db, token: string, bad: SQL) {
  return db.insert(auditLog).select(sql`
    SELECT id, actor_type, actor_id, action, target_type, target_id, metadata, ip_prefix, created_at
    FROM audit_log
    WHERE id = ${token} AND (${bad})
  `);
}

export async function createRole(
  db: Db,
  input: {
    id: string;
    name: string;
    actorId: string;
    at: number;
    sections?: readonly Section[];
    bootstrapEmail: string;
  },
): Promise<'ok' | 'conflict' | 'forbidden'> {
  const sections = normaliseRoleSections(input.sections ?? []);
  const asksForAdmin = sections.some(
    (section) => section === 'platform.admin' || section === 'access.admin',
  );
  const insertedGuard = sql`${asksForAdmin ? actualAdminSql(input.actorId, input.bootstrapEmail) : sql`1 = 1`}
    AND NOT EXISTS (SELECT 1 FROM roles WHERE lower(name) = lower(${input.name}))`;
  const proposed = sections.length
    ? sql`(SELECT column1 AS section FROM (VALUES ${sql.join(
        sections.map((section) => sql`(${section})`),
        sql`, `,
      )}))`
    : sql`(SELECT NULL AS section WHERE 0)`;
  await db.batch([
    db.insert(roles).select(
      sql`SELECT ${input.id}, ${input.name}, 0, ${input.actorId}, ${input.actorId}, ${input.at}, ${input.at}
          WHERE ${insertedGuard}`,
    ),
    ...(sections.length === 0
      ? []
      : [
          db.insert(roleSections).select(
            sql`SELECT ${input.id}, proposed.section FROM ${proposed} proposed
                WHERE EXISTS (SELECT 1 FROM roles WHERE id = ${input.id})`,
          ),
        ]),
    db.insert(roles).select(sql`
      SELECT id, name, system, created_by, updated_by, created_at, updated_at
      FROM roles
      WHERE id = ${input.id}
        AND (SELECT COUNT(*) FROM role_sections WHERE role_id = ${input.id}) != ${sections.length}
    `),
  ]);
  const [created] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.id, input.id))
    .limit(1);
  if (!created) {
    const [clash] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(sql`lower(${roles.name}) = lower(${input.name})`)
      .limit(1);
    return clash ? 'conflict' : 'forbidden';
  }
  return 'ok';
}

export async function renameRole(
  db: Db,
  id: string,
  name: string,
  actorId: string,
  at: number,
): Promise<'ok' | 'conflict' | 'locked' | 'missing'> {
  const updated = await db
    .update(roles)
    .set({ name, updatedBy: actorId, updatedAt: at })
    .where(
      and(
        eq(roles.id, id),
        sql`${roles.id} <> ${ROLE_IDS.admin}`,
        sql`NOT EXISTS (
          SELECT 1 FROM roles other
          WHERE other.id <> ${id} AND lower(other.name) = lower(${name})
        )`,
      ),
    )
    .returning({ id: roles.id });
  if (updated.length > 0) return 'ok';
  const existing = await findRole(db, id);
  if (!existing) return 'missing';
  if (existing.id === ROLE_IDS.admin) return 'locked';
  return 'conflict';
}

/** Replaces the sections of a role. The Admin role keeps every section that has a page. The guard is decided once, before any section row changes. */
export async function setRoleSections(
  db: Db,
  id: string,
  requested: readonly Section[],
  actorId: string,
  at: number,
  bootstrapEmail: string,
  audit: AuditEntry,
): Promise<'ok' | 'locked' | 'forbidden' | 'missing'> {
  const sections = normaliseRoleSections(requested);
  const values = sections.length
    ? sql.join(
        sections.map((section) => sql`(${section})`),
        sql`, `,
      )
    : sql`('')`;
  const proposed = sections.length
    ? sql`(SELECT column1 AS section FROM (VALUES ${values}))`
    : sql`(SELECT NULL AS section WHERE 0)`;
  const guard = sql`
    EXISTS (SELECT 1 FROM roles WHERE id = ${id})
    AND (${id} <> ${ROLE_IDS.admin} OR ${sections.length} = ${GRANTABLE_SECTION_COUNT})
    AND (
      NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id = ${actorId} AND role_id = ${id})
      OR NOT EXISTS (
        SELECT 1 FROM ${proposed} proposed
        WHERE proposed.section NOT IN ${actorSectionsSql(actorId)}
      )
    )
    AND (
      NOT EXISTS (
        SELECT 1 FROM ${proposed} proposed
        WHERE proposed.section IN ('platform.admin', 'access.admin')
          AND NOT EXISTS (
            SELECT 1 FROM role_sections current
            WHERE current.role_id = ${id} AND current.section = proposed.section
          )
      )
      OR ${actualAdminSql(actorId, bootstrapEmail)}
    )
    AND (
      NOT EXISTS (
        SELECT 1 FROM role_sections current
        WHERE current.role_id = ${id}
          AND current.section IN ('platform.admin', 'access.admin')
          AND NOT EXISTS (
            SELECT 1 FROM ${proposed} proposed
            WHERE proposed.section = current.section
          )
      )
      OR ${actualAdminSql(actorId, bootstrapEmail)}
    )
  `;
  const token = newId(at);
  const held = guardHeldSql(token);
  const keep = sections.length
    ? sql`${roleSections.section} IN (${sql.join(
        sections.map((section) => sql`${section}`),
        sql`, `,
      )})`
    : sql`0 = 1`;
  await db.batch([
    auditInsertIfId(db, token, audit, guard),
    db
      .update(roles)
      .set({ updatedBy: actorId, updatedAt: at })
      .where(and(eq(roles.id, id), held)),
    ...(sections.length === 0
      ? []
      : [
          db.insert(roleSections).select(
            sql`SELECT ${id}, proposed.section FROM ${proposed} proposed
                WHERE ${held}
                  AND NOT EXISTS (
                    SELECT 1 FROM role_sections current
                    WHERE current.role_id = ${id} AND current.section = proposed.section
                  )`,
          ),
        ]),
    db.delete(roleSections).where(and(eq(roleSections.roleId, id), held, sql`NOT (${keep})`)),
    abortBatch(
      db,
      token,
      sql`(SELECT COUNT(*) FROM role_sections WHERE role_id = ${id}) != ${sections.length}`,
    ),
  ]);
  const wrote = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(eq(auditLog.id, token))
    .limit(1);
  if (wrote.length > 0) return 'ok';
  const existing = await findRole(db, id);
  if (!existing) return 'missing';
  if (existing.id === ROLE_IDS.admin && sections.length !== GRANTABLE_SECTION_COUNT)
    return 'locked';
  return 'forbidden';
}

export async function deleteRole(
  db: Db,
  id: string,
  actorId: string,
  bootstrapEmail: string,
): Promise<'ok' | 'system' | 'missing' | 'forbidden'> {
  const removed = await db
    .delete(roles)
    .where(
      sql`${roles.id} = ${id}
        AND ${roles.system} = 0
        AND (
          NOT EXISTS (
            SELECT 1 FROM role_sections rs
            WHERE rs.role_id = ${id}
              AND rs.section IN ('platform.admin', 'access.admin')
          )
          OR ${actualAdminSql(actorId, bootstrapEmail)}
        )`,
    )
    .returning({ id: roles.id });
  if (removed.length > 0) return 'ok';
  const [role] = await db.select().from(roles).where(eq(roles.id, id)).limit(1);
  if (!role) return 'missing';
  if (role.system) return 'system';
  return 'forbidden';
}

/**
 * Replaces the roles a person holds. The last-admin rule and the grant rule are decided inside the
 * batch, against the rows as they were before it, and every later statement depends on that one row.
 */
export async function setUserRoles(
  db: Db,
  input: {
    userId: string;
    roleIds: readonly string[];
    /** Undefined leaves the title unchanged. Null clears it. */
    jobTitle?: string | null;
    grantedBy: string;
    at: number;
    bootstrapEmail: string;
    audit?: AuditEntry;
  },
): Promise<'ok' | 'missing' | 'last_admin' | 'unknown_role' | 'forbidden'> {
  const [user] = await db.select().from(users).where(eq(users.id, input.userId)).limit(1);
  if (!user) return 'missing';
  const unique = [...new Set(input.roleIds)];
  if (unique.length > 0) {
    const known = await db
      .select({ id: roles.id })
      .from(roles)
      .where(
        sql`${roles.id} IN (${sql.join(
          unique.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      );
    if (known.length !== unique.length) return 'unknown_role';
  }
  const keepsAdmin = unique.includes(ROLE_IDS.admin);
  const roleList = unique.length
    ? sql.join(
        unique.map((id) => sql`${id}`),
        sql`, `,
      )
    : sql`NULL`;
  const grantOk = sql`
    (
      ${input.userId} <> ${input.grantedBy}
      OR NOT EXISTS (
        SELECT 1 FROM role_sections rs
        WHERE rs.role_id IN (${roleList})
          AND rs.section NOT IN ${actorSectionsSql(input.grantedBy)}
      )
    )
    AND (
      NOT EXISTS (
        SELECT 1 FROM role_sections rs
        WHERE rs.role_id IN (${roleList})
          AND rs.section IN ('platform.admin', 'access.admin')
      )
      OR (
        ${actualAdminSql(input.grantedBy, input.bootstrapEmail)}
        AND ${input.userId} <> ${input.grantedBy}
      )
      OR (
        ${input.userId} = ${input.grantedBy}
        AND NOT EXISTS (
          SELECT 1 FROM role_sections rs
          WHERE rs.role_id IN (${roleList})
            AND rs.section IN ('platform.admin', 'access.admin')
            AND rs.section NOT IN ${actorSectionsSql(input.grantedBy)}
        )
      )
    )
    AND (
      ${keepsAdmin ? sql`0` : sql`1`} = 1
      OR (
        ${actualAdminSql(input.grantedBy, input.bootstrapEmail)}
        AND ${input.userId} <> ${input.grantedBy}
      )
      OR (
        ${input.userId} = ${input.grantedBy}
        AND EXISTS (
          SELECT 1 FROM user_roles
          WHERE user_id = ${input.grantedBy} AND role_id = ${ROLE_IDS.admin}
        )
      )
    )
    AND (
      ${input.userId} = ${input.grantedBy}
      OR ${actualAdminSql(input.grantedBy, input.bootstrapEmail)}
      OR NOT EXISTS (
        SELECT 1 FROM user_roles ur
        JOIN role_sections rs ON rs.role_id = ur.role_id
        WHERE ur.user_id = ${input.userId}
          AND rs.section IN ('platform.admin', 'access.admin')
          AND ${unique.length === 0 ? sql`1 = 1` : sql`ur.role_id NOT IN (${roleList})`}
      )
    )
  `;
  const anotherAdmin = sql`EXISTS (
    SELECT 1 FROM users other
    WHERE other.id <> ${input.userId}
      AND other.disabled_at IS NULL
      AND (
        other.role = 'admin'
        OR EXISTS (
          SELECT 1 FROM user_roles ur
          WHERE ur.user_id = other.id AND ur.role_id = ${ROLE_IDS.admin}
        )
      )
  )`;
  const adminOk = sql`(
    ${keepsAdmin ? sql`1` : sql`0`} = 1
    OR NOT EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = ${input.userId}
        AND u.disabled_at IS NULL
        AND (
          u.email = ${input.bootstrapEmail}
          OR u.role = 'admin'
          OR EXISTS (
            SELECT 1 FROM user_roles ur
            WHERE ur.user_id = u.id AND ur.role_id = ${ROLE_IDS.admin}
          )
        )
    )
    OR (
      NOT EXISTS (
        SELECT 1 FROM users u WHERE u.id = ${input.userId} AND u.email = ${input.bootstrapEmail}
      )
      AND ${anotherAdmin}
    )
  )`;
  const token = newId(input.at);
  const held = guardHeldSql(token);
  const keep = unique.length ? sql`${userRoles.roleId} IN (${roleList})` : sql`0 = 1`;
  const audit = input.audit ?? {
    actorType: 'user' as const,
    actorId: input.grantedBy,
    action: 'user.roles_change',
    targetType: 'user',
    targetId: input.userId,
    at: input.at,
  };
  await db.batch([
    auditInsertIfId(
      db,
      token,
      audit,
      sql`EXISTS (SELECT 1 FROM users WHERE id = ${user.id}) AND ${grantOk} AND ${adminOk}`,
    ),
    ...unique.map((roleId) =>
      db.insert(userRoles).select(
        sql`SELECT ${user.id}, ${roleId}, ${input.grantedBy}, ${input.at}
            WHERE ${held}
              AND NOT EXISTS (
                SELECT 1 FROM user_roles WHERE user_id = ${user.id} AND role_id = ${roleId}
              )`,
      ),
    ),
    db.delete(userRoles).where(and(eq(userRoles.userId, user.id), held, sql`NOT (${keep})`)),
    db
      .update(users)
      .set({
        role: legacyRoleFor(unique),
        ...(input.jobTitle !== undefined ? { jobTitle: input.jobTitle } : {}),
      })
      .where(and(eq(users.id, user.id), held)),
    abortBatch(
      db,
      token,
      sql`(SELECT COUNT(*) FROM user_roles WHERE user_id = ${user.id}) != ${unique.length}
        OR (SELECT role FROM users WHERE id = ${user.id}) != ${legacyRoleFor(unique)}`,
    ),
  ]);
  const wrote = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(eq(auditLog.id, token))
    .limit(1);
  if (wrote.length > 0) return 'ok';
  const [reason] = await db
    .select({
      grantOk: sql<number>`${grantOk}`,
      adminOk: sql<number>`${adminOk}`,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  if (!reason || Number(reason.grantOk) !== 1) return 'forbidden';
  if (Number(reason.adminOk) !== 1) return 'last_admin';
  return 'forbidden';
}

export async function latestMapping(db: Db): Promise<RegionMapping> {
  const [versionRow] = await db
    .select({ version: sql<number>`max(${accessRegionMap.mappingVersion})` })
    .from(accessRegionMap);
  const version = Number(versionRow?.version ?? 0);
  if (!version) return { version: 0, directorGroup: '', entries: [] };
  const rows = await db
    .select()
    .from(accessRegionMap)
    .where(eq(accessRegionMap.mappingVersion, version));
  const entries: MappingEntry[] = rows.map((row) => ({
    kind: row.kind as MappingEntry['kind'],
    value: row.value,
    region: row.region,
  }));
  const director = entries.find((entry) => entry.kind === 'team' && entry.region === 'all');
  return mappingForPage(version, director?.value ?? '', entries);
}

export async function saveMapping(
  db: Db,
  directorGroup: string,
  entries: readonly MappingEntry[],
): Promise<RegionMapping> {
  const current = await latestMapping(db);
  const version = current.version + 1;
  const group = directorGroup.trim();
  const stored = entries.filter((entry) => !(entry.kind === 'team' && entry.region === 'all'));
  if (group !== '') stored.push({ kind: 'team', value: group, region: 'all' });
  // An empty save used to return version + 1 and write no rows, so the previous map stayed in force.
  if (stored.length === 0) {
    throw new AppError('validation', 'A region map needs at least one entry');
  }
  await db.insert(accessRegionMap).values(
    stored.map((entry) => ({
      mappingVersion: version,
      kind: entry.kind,
      value: entry.value,
      region: entry.region,
    })),
  );
  return mappingForPage(version, group, stored);
}

/**
 * The director group is stored as a team row with region `all`.
 * The Access page shows that value in its own field, so the same row is not also a table entry.
 * Scope still reads `directorGroup`. One stored row is hidden, and any other entry stays.
 */
function mappingForPage(
  version: number,
  directorGroup: string,
  entries: readonly MappingEntry[],
): RegionMapping {
  const group = directorGroup.trim();
  let hidden = false;
  return {
    version,
    directorGroup: group,
    entries: entries.filter((entry) => {
      if (hidden || group === '') return true;
      const storedDirector =
        entry.kind === 'team' && entry.region === 'all' && entry.value === group;
      if (!storedDirector) return true;
      hidden = true;
      return false;
    }),
  };
}

export interface StoredScope {
  regions: 'all' | string[];
  director: boolean;
  computedAt: number;
  expiresAt: number;
}

export async function readScope(db: Db, userId: string): Promise<StoredScope | null> {
  const [row] = await db
    .select()
    .from(accessScopes)
    .where(eq(accessScopes.userId, userId))
    .limit(1);
  if (!row) return null;
  return {
    regions: row.regions,
    director: row.director,
    computedAt: row.computedAt,
    expiresAt: row.expiresAt,
  };
}

/** The most recent derivation, so a repeat read can skip writing the same value again. */
export async function latestDecision(db: Db, userId: string): Promise<ScopeResult | null> {
  const [row] = await db
    .select({ result: scopeDecisions.result })
    .from(scopeDecisions)
    .where(eq(scopeDecisions.userId, userId))
    .orderBy(desc(scopeDecisions.computedAt), desc(scopeDecisions.id))
    .limit(1);
  if (!row || !row.result || typeof row.result !== 'object') return null;
  return row.result as ScopeResult;
}

export async function writeScope(
  db: Db,
  userId: string,
  result: ScopeResult,
  at: number,
  ttlMs: number,
): Promise<void> {
  await db
    .insert(accessScopes)
    .values({
      userId,
      regions: result.regions === 'all' ? 'all' : [...result.regions],
      director: result.director,
      computedAt: at,
      expiresAt: at + ttlMs,
    })
    .onConflictDoUpdate({
      target: accessScopes.userId,
      set: {
        regions: result.regions === 'all' ? 'all' : [...result.regions],
        director: result.director,
        computedAt: at,
        expiresAt: at + ttlMs,
      },
    });
}

export async function writeDecision(
  db: Db,
  input: {
    id: string;
    userId: string;
    inputs: unknown;
    mappingVersion: number;
    result: unknown;
    reason: string | null;
    at: number;
  },
): Promise<void> {
  await db.insert(scopeDecisions).values({
    id: input.id,
    userId: input.userId,
    inputs: input.inputs,
    mappingVersion: input.mappingVersion,
    result: input.result,
    reason: input.reason,
    computedAt: input.at,
  });
}

export async function listDecisions(db: Db, userId: string) {
  return db
    .select()
    .from(scopeDecisions)
    .where(eq(scopeDecisions.userId, userId))
    .orderBy(desc(scopeDecisions.computedAt), desc(scopeDecisions.id));
}

/** Opens a review unless this person already has an open one for the same reason. */
export async function openReview(
  db: Db,
  userId: string,
  reason: string,
  at: number,
  id: string,
): Promise<void> {
  const [existing] = await db
    .select({ id: scopeReviews.id })
    .from(scopeReviews)
    .where(
      and(
        eq(scopeReviews.userId, userId),
        eq(scopeReviews.reason, reason),
        eq(scopeReviews.status, 'open'),
      ),
    )
    .limit(1);
  if (existing) return;
  try {
    await db.insert(scopeReviews).values({
      id,
      userId,
      reason,
      status: 'open',
      createdAt: at,
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
}

export async function listReviews(db: Db, status: 'open' | 'resolved' | 'all') {
  return db
    .select()
    .from(scopeReviews)
    .where(status === 'all' ? undefined : eq(scopeReviews.status, status))
    .orderBy(desc(scopeReviews.createdAt));
}

export async function findReview(db: Db, id: string) {
  const [row] = await db.select().from(scopeReviews).where(eq(scopeReviews.id, id)).limit(1);
  return row ?? null;
}

export async function resolveReview(
  db: Db,
  input: {
    id: string;
    actorId: string;
    reason: string;
    exceptionRegions: string[] | null;
    exceptionDays: number | null;
    at: number;
  },
): Promise<'ok' | 'missing' | 'closed'> {
  const review = await findReview(db, input.id);
  if (!review) return 'missing';
  if (review.status !== 'open') return 'closed';
  const days = input.exceptionDays;
  if (days !== null && (days < 1 || days > MAX_EXCEPTION_DAYS)) return 'closed';
  await db
    .update(scopeReviews)
    .set({
      status: 'resolved',
      resolvedBy: input.actorId,
      resolutionReason: input.reason,
      resolvedAt: input.at,
      exceptionRegions: input.exceptionRegions,
      exceptionExpiresAt: days === null ? null : input.at + days * DAY_MS,
    })
    .where(and(eq(scopeReviews.id, input.id), eq(scopeReviews.status, 'open')));
  return 'ok';
}

export async function activeException(
  db: Db,
  userId: string,
  now: number,
): Promise<{ reviewId: string; regions: string[] } | null> {
  const rows = await db
    .select()
    .from(scopeReviews)
    .where(and(eq(scopeReviews.userId, userId), eq(scopeReviews.status, 'resolved')));
  const live = rows.find(
    (row) =>
      row.exceptionExpiresAt !== null &&
      row.exceptionExpiresAt > now &&
      (row.exceptionRegions?.length ?? 0) > 0,
  );
  if (!live?.exceptionRegions) return null;
  return { reviewId: live.id, regions: live.exceptionRegions };
}

/**
 * `target_type` is always `scope_review` on this action, so the predicate can use
 * `idx_audit_log_target (target_type, target_id)` instead of scanning `audit_log`.
 */
function expireAuditMatch(targetId: string | typeof scopeReviews.id) {
  return and(
    eq(auditLog.targetType, 'scope_review'),
    eq(auditLog.targetId, targetId),
    eq(auditLog.action, 'access.exception_expire'),
  );
}

export async function exceptionAudited(db: Db, reviewId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(expireAuditMatch(reviewId))
    .limit(1);
  return row !== undefined;
}

/** Rows per NOT EXISTS select. Inserts for that page go out as one `db.batch`. */
const EXCEPTION_AUDIT_BATCH = 400;

/**
 * Audits resolved reviews past `exception_expires_at` that are not already audited.
 * One NOT EXISTS query per page, then one batched insert. Returns no rows: the sign-in caller
 * still writes an audit for every row it is given, and that walk is one query per review.
 */
export async function expiredExceptions(
  db: Db,
  now: number,
): Promise<(typeof scopeReviews.$inferSelect)[]> {
  for (;;) {
    const rows = await db
      .select({
        id: scopeReviews.id,
        userId: scopeReviews.userId,
        exceptionRegions: scopeReviews.exceptionRegions,
      })
      .from(scopeReviews)
      .where(
        and(
          eq(scopeReviews.status, 'resolved'),
          isNotNull(scopeReviews.exceptionExpiresAt),
          lte(scopeReviews.exceptionExpiresAt, now),
          isNotNull(scopeReviews.exceptionRegions),
          notExists(
            db.select({ id: auditLog.id }).from(auditLog).where(expireAuditMatch(scopeReviews.id)),
          ),
        ),
      )
      .limit(EXCEPTION_AUDIT_BATCH);
    if (rows.length === 0) break;
    const [first, ...rest] = rows.map((row) =>
      auditInsert(db, {
        actorType: 'system',
        action: 'access.exception_expire',
        targetType: 'scope_review',
        targetId: row.id,
        metadata: {
          userId: row.userId,
          regions: row.exceptionRegions,
          why: 'The exception reached its expiry',
        },
        at: now,
      }),
    );
    if (!first) break;
    await db.batch([first, ...rest]);
  }
  return [];
}
