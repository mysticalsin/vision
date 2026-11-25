import {
  RETENTION_RUN_ACTION,
  newId,
  retentionRunFromMetadata,
  type RetentionRunAudit,
} from '@vision/core';
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../client.js';
import { auditLog } from '../schema.js';
import type { ActorType } from '../types.js';

export interface AuditEntry {
  actorType: ActorType;
  actorId?: string | null;
  /** Dotted verb, e.g. `upload.complete`, `source.download`. */
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  /** Small JSON detail. Never put secrets or file contents here. */
  metadata?: Record<string, unknown> | null;
  /**
   * SQL expression stored instead of `metadata`. The expression must evaluate to JSON text, so a batch can
   * count rows in the same statement. Ignored when unset.
   */
  metadataSql?: SQL;
  /** Truncated client address (see the API's `ipPrefix`), never a full IP. */
  ipPrefix?: string | null;
  /** Epoch ms. */
  at: number;
}

/** The INSERT for one audit row, for callers that commit it atomically inside a `db.batch`. */
export function auditInsert(db: Db, entry: AuditEntry) {
  return db.insert(auditLog).values({
    id: newId(entry.at),
    actorType: entry.actorType,
    actorId: entry.actorId ?? null,
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    metadata: entry.metadataSql ?? entry.metadata ?? null,
    ipPrefix: entry.ipPrefix ?? null,
    createdAt: entry.at,
  });
}

/** Appends one audit row. Callers that must not proceed without a record await it before acting. */
export async function recordAudit(db: Db, entry: AuditEntry): Promise<void> {
  await auditInsert(db, entry);
}

/** Appends one audit row and returns its id, so a later statement can record the outcome. */
export async function recordAuditRow(db: Db, entry: AuditEntry): Promise<string> {
  const rowId = newId(entry.at);
  await db.insert(auditLog).values({
    id: rowId,
    actorType: entry.actorType,
    actorId: entry.actorId ?? null,
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    metadata: entry.metadata ?? null,
    ipPrefix: entry.ipPrefix ?? null,
    createdAt: entry.at,
  });
  return rowId;
}

/** Records the outcome on an audit row that was written before the action. */
export async function setAuditMetadata(
  db: Db,
  id: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await db.update(auditLog).set({ metadata }).where(eq(auditLog.id, id));
}

/** The newest retention run, or null when none is recorded or the document is not one. */
export async function latestRetentionRun(db: Db): Promise<RetentionRunAudit | null> {
  const [row] = await db
    .select({ metadata: auditLog.metadata })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.action, RETENTION_RUN_ACTION),
        eq(auditLog.actorType, 'system'),
        isNull(auditLog.actorId),
      ),
    )
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  return retentionRunFromMetadata(row?.metadata ?? null);
}

/**
 * Like `auditInsert`, but the row is written only when `guard` (a SQL boolean expression) holds at that point of
 * the batch. Lets a conditional mutation and its audit row stand or fall together.
 */
export function auditInsertIf(db: Db, entry: AuditEntry, guard: SQL) {
  return auditInsertIfId(db, newId(entry.at), entry, guard);
}

/** Same as `auditInsertIf`, with the id chosen by the caller so later statements can depend on this row. */
export function auditInsertIfId(db: Db, id: string, entry: AuditEntry, guard: SQL) {
  return db.insert(auditLog).select(
    sql`SELECT ${id}, ${entry.actorType}, ${entry.actorId ?? null}, ${entry.action},
        ${entry.targetType ?? null}, ${entry.targetId ?? null},
        ${entry.metadata ? JSON.stringify(entry.metadata) : null}, ${entry.ipPrefix ?? null}, ${entry.at}
        WHERE ${guard}`,
  );
}
