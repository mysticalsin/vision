import {
  RETENTION_RUN_ACTION,
  newId,
  type BuyerConcern,
  type BuyerPurgeCount,
  type RetentionRunAudit,
  type RetentionStore,
} from '@vision/core';
import { and, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { recordAudit } from './repos/audit.js';
import * as settingsRepo from './repos/settings.js';
import { UPLOAD_CLAIM_LEASE_MS } from './repos/uploads.js';
import * as uploadAbortsRepo from './repos/upload-aborts.js';
import {
  assumptionEntries,
  auditLog,
  buyerContentClock,
  calculatorOpens,
  championBriefs,
  shareQuestions,
  uploads,
} from './schema.js';

/**
 * Adapts D1 to core's RetentionStore. Each method is one `DELETE ... WHERE rowid IN (SELECT rowid ... LIMIT n)`,
 * since SQLite has no `DELETE ... LIMIT`. Table and column names are fixed literals; only values are bound.
 */
function counted(value: unknown): number {
  const n = typeof value === 'bigint' || typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0;
}

export function createRetentionStore(db: Db, options?: { dryRun?: boolean }): RetentionStore {
  const dryRun = options?.dryRun === true;
  let openRunId: string | null = null;
  async function countLimited(table: string, where: ReturnType<typeof sql>, limit: number) {
    const rows = await db.all<{ n: number }>(
      // nosemgrep: vision-sql-raw-non-literal -- `table` is a fixed literal passed by the calls below; no input reaches it.
      sql`SELECT COUNT(*) AS n FROM (SELECT rowid FROM ${sql.raw(table)} WHERE ${where} LIMIT ${limit})`,
    );
    return counted(rows[0]?.n);
  }
  async function deleteLimited(table: string, where: ReturnType<typeof sql>, limit: number) {
    if (dryRun) return countLimited(table, where, limit);
    const result = await db.run(
      // nosemgrep: vision-sql-raw-non-literal -- `table` is a fixed literal passed by the calls below; no input reaches it.
      sql`DELETE FROM ${sql.raw(table)} WHERE rowid IN (SELECT rowid FROM ${sql.raw(table)} WHERE ${where} LIMIT ${limit})`,
    );
    return result.meta.changes;
  }
  /** A share's end: the earlier of its expiry and its revocation; null (never matches `< x`) while it is still open. */
  const shareEndedBefore = (endedBefore: number) =>
    sql`SELECT id FROM shares WHERE (CASE WHEN revoked_at IS NULL THEN expires_at WHEN expires_at IS NULL THEN revoked_at ELSE MIN(revoked_at, expires_at) END) < ${endedBefore}`;
  return {
    retentionSetting: () => settingsRepo.get(db, 'retentionMonths'),
    deleteOtpChallenges: (before, limit) =>
      deleteLimited('otp_challenges', sql`created_at < ${before}`, limit),
    deleteSessions: (now, idleBefore, limit) =>
      deleteLimited('sessions', sql`expires_at <= ${now} OR last_seen_at <= ${idleBefore}`, limit),
    deleteViewerSessions: (now, limit) =>
      deleteLimited('viewer_sessions', sql`expires_at <= ${now}`, limit),
    deleteRateLimits: (before, limit) =>
      deleteLimited('rate_limits', sql`window_start < ${before}`, limit),
    deleteDevOutbox: (before, limit) =>
      deleteLimited('dev_outbox', sql`created_at < ${before}`, limit),
    deleteScopeDecisions: (before, limit) =>
      deleteLimited('scope_decisions', sql`computed_at < ${before}`, limit),
    deleteViewEvents: (before, limit) =>
      deleteLimited('view_events', sql`created_at < ${before}`, limit),
    deleteAuditLog: (before, limit) =>
      deleteLimited('audit_log', sql`created_at < ${before}`, limit),
    deleteReadNotifications: (before, limit) =>
      deleteLimited('notifications', sql`read_at IS NOT NULL AND read_at < ${before}`, limit),
    // Same marker as privacy erase; the id suffix keeps the unique (share, email) index satisfied.
    anonymiseEndedViewers: async (endedBefore, limit) => {
      const eligible = sql`email <> 'erased' AND email NOT LIKE 'erased:%' AND share_id IN (${shareEndedBefore(endedBefore)})`;
      if (dryRun) {
        const rows = await db.all<{ n: number }>(
          sql`SELECT COUNT(*) AS n FROM (SELECT rowid FROM viewers WHERE ${eligible} LIMIT ${limit})`,
        );
        return counted(rows[0]?.n);
      }
      const result = await db.run(
        sql`UPDATE viewers SET email = 'erased:' || id, domain = 'erased'
            WHERE rowid IN (SELECT rowid FROM viewers WHERE ${eligible} LIMIT ${limit})`,
      );
      return result.meta.changes;
    },
    deleteEndedShareRecipients: (endedBefore, limit) =>
      deleteLimited('share_recipients', sql`share_id IN (${shareEndedBefore(endedBefore)})`, limit),
    deleteEndedShareViewerSessions: (endedBefore, limit) =>
      deleteLimited('viewer_sessions', sql`share_id IN (${shareEndedBefore(endedBefore)})`, limit),
    listAbandonedUploads: (before, at, limit) =>
      db
        .select({
          id: uploads.id,
          key: uploads.key,
          r2UploadId: uploads.r2UploadId,
          createdBy: uploads.createdBy,
        })
        .from(uploads)
        .where(
          and(
            isNull(uploads.completedAt),
            lt(uploads.createdAt, before),
            or(isNull(uploads.claimedAt), lte(uploads.claimedAt, at - UPLOAD_CLAIM_LEASE_MS)),
          ),
        )
        .orderBy(uploads.createdAt)
        .limit(limit),
    deleteAbandonedUploads: async (ids, at) => {
      if (ids.length === 0) return [];
      const where = and(
        inArray(uploads.id, [...ids]),
        isNull(uploads.completedAt),
        or(isNull(uploads.claimedAt), lte(uploads.claimedAt, at - UPLOAD_CLAIM_LEASE_MS)),
      );
      if (dryRun) {
        const rows = await db.select({ id: uploads.id }).from(uploads).where(where);
        return rows.map((row) => row.id);
      }
      const deleted = await db.delete(uploads).where(where).returning({ id: uploads.id });
      return deleted.map((row) => row.id);
    },
    uploadAborts: {
      remember: (row) => uploadAbortsRepo.remember(db, row),
      rememberMany: (rows) => uploadAbortsRepo.rememberMany(db, rows),
      dropCapped: (now, limit) => uploadAbortsRepo.dropCapped(db, now, limit),
      lease: (limit, now) => uploadAbortsRepo.lease(db, limit, now),
      forgetLeased: (ids, at) => uploadAbortsRepo.forgetLeased(db, ids, at),
      releaseLeased: (ids, at) => uploadAbortsRepo.releaseLeased(db, ids, at),
      dropLeased: (ids, at) => uploadAbortsRepo.dropLeased(db, ids, at),
    },
    purgeBuyerConcern: (concern, before, limit) =>
      purgeBuyerConcern(db, concern, before, limit, dryRun),
    observeBuyerBacklog: (before) => observeBuyerBacklog(db, before),
    purgeUnsavedClocks: (before, limit) => purgeUnsavedClocks(db, before, limit, dryRun),
    beginRetentionRun: async (audit) => {
      const id = newId(audit.startedAt);
      openRunId = id;
      await db.insert(auditLog).values({
        id,
        actorType: 'system',
        actorId: null,
        action: RETENTION_RUN_ACTION,
        metadata: retentionMetadata(audit),
        createdAt: audit.startedAt,
      });
    },
    recordRetentionRun: async (audit) => {
      const metadata = retentionMetadata(audit);
      if (openRunId === null) {
        await recordAudit(db, {
          actorType: 'system',
          action: RETENTION_RUN_ACTION,
          metadata,
          at: audit.endedAt,
        });
        return;
      }
      await db.update(auditLog).set({ metadata }).where(eq(auditLog.id, openRunId));
    },
  };
}

function retentionMetadata(audit: RetentionRunAudit) {
  return {
    startedAt: audit.startedAt,
    endedAt: audit.endedAt,
    outcome: audit.outcome,
    counts: audit.counts,
    ...(audit.failed && audit.failed.length > 0 ? { failed: [...audit.failed] } : {}),
  };
}

function changesOf(result: { meta?: { changes?: number } } | undefined): number {
  const changes = result?.meta?.changes;
  return typeof changes === 'number' && Number.isInteger(changes) && changes > 0 ? changes : 0;
}

/** A clock with no content row. The key shape matches the purge for that kind. */
function unsavedClockWhere(before: number) {
  return sql`first_stored_at < ${before} AND (
    (kind = 'entry' AND NOT EXISTS (
      SELECT 1 FROM assumption_entries e
      WHERE buyer_content_clock.key = e.share_id || ':' || e.viewer_id || ':' || e.assumption_id
    ))
    OR (kind = 'open' AND NOT EXISTS (
      SELECT 1 FROM calculator_opens o
      WHERE buyer_content_clock.key = o.share_id || ':' || o.viewer_id
    ))
    OR (kind = 'brief' AND NOT EXISTS (
      SELECT 1 FROM champion_briefs b
      WHERE buyer_content_clock.key = b.share_id || ':' || b.viewer_id
    ))
    OR (kind = 'question' AND NOT EXISTS (
      SELECT 1 FROM share_questions q
      WHERE buyer_content_clock.key = q.viewer_id || ':' || q.id
    ))
  )`;
}

async function purgeUnsavedClocks(
  db: Db,
  before: number,
  limit: number,
  dryRun = false,
): Promise<number> {
  const where = unsavedClockWhere(before);
  if (dryRun) {
    const rows = await db.all<{ n: number }>(
      sql`SELECT COUNT(*) AS n FROM (SELECT rowid FROM buyer_content_clock WHERE ${where} LIMIT ${limit})`,
    );
    return counted(rows[0]?.n);
  }
  const result = await db.run(
    sql`DELETE FROM buyer_content_clock WHERE rowid IN (
      SELECT rowid FROM buyer_content_clock WHERE ${where} ORDER BY first_stored_at, kind, key LIMIT ${limit}
    )`,
  );
  return result.meta.changes;
}

/** Two deletes, selection inside each, one batch. The clock goes first so a crash cannot orphan it. */
async function purgeBuyerConcern(
  db: Db,
  concern: BuyerConcern,
  before: number,
  limit: number,
  dryRun = false,
): Promise<BuyerPurgeCount> {
  const pair = {
    questions: [
      sql`kind = 'question' AND key IN (SELECT viewer_id || ':' || id FROM share_questions WHERE created_at < ${before} ORDER BY created_at, id LIMIT ${limit})`,
      sql`rowid IN (SELECT rowid FROM share_questions WHERE created_at < ${before} ORDER BY created_at, id LIMIT ${limit})`,
    ],
    entries: [
      sql`kind = 'entry' AND key IN (SELECT share_id || ':' || viewer_id || ':' || assumption_id FROM assumption_entries WHERE first_stored_at < ${before} ORDER BY first_stored_at, id LIMIT ${limit})`,
      sql`rowid IN (SELECT rowid FROM assumption_entries WHERE first_stored_at < ${before} ORDER BY first_stored_at, id LIMIT ${limit})`,
    ],
    opens: [
      sql`kind = 'open' AND key IN (SELECT share_id || ':' || viewer_id FROM calculator_opens WHERE first_stored_at < ${before} ORDER BY first_stored_at, share_id, viewer_id LIMIT ${limit})`,
      sql`rowid IN (SELECT rowid FROM calculator_opens WHERE first_stored_at < ${before} ORDER BY first_stored_at, share_id, viewer_id LIMIT ${limit})`,
    ],
    briefs: [
      sql`kind = 'brief' AND key IN (SELECT share_id || ':' || viewer_id FROM champion_briefs WHERE first_stored_at < ${before} ORDER BY first_stored_at, id LIMIT ${limit})`,
      sql`rowid IN (SELECT rowid FROM champion_briefs WHERE first_stored_at < ${before} ORDER BY first_stored_at, id LIMIT ${limit})`,
    ],
  }[concern];
  const content = {
    questions: shareQuestions,
    entries: assumptionEntries,
    opens: calculatorOpens,
    briefs: championBriefs,
  }[concern];
  const [clockWhere, rowWhere] = pair;
  if (dryRun) {
    const table = {
      questions: 'share_questions',
      entries: 'assumption_entries',
      opens: 'calculator_opens',
      briefs: 'champion_briefs',
    }[concern];
    const clocks = await db.all<{ n: number }>(
      sql`SELECT COUNT(*) AS n FROM buyer_content_clock WHERE ${clockWhere}`,
    );
    const rows = await db.all<{ n: number }>(
      // nosemgrep: vision-sql-raw-non-literal -- `table` is one of the four fixed names above.
      sql`SELECT COUNT(*) AS n FROM ${sql.raw(table)} WHERE ${rowWhere}`,
    );
    return { clocks: counted(clocks[0]?.n), content: counted(rows[0]?.n) };
  }
  const [clocks, rows] = await db.batch([
    db.delete(buyerContentClock).where(clockWhere),
    db.delete(content).where(rowWhere),
  ]);
  return { clocks: changesOf(clocks), content: changesOf(rows) };
}

async function observeBuyerBacklog(db: Db, before: number) {
  const rows = await db.all<{ concern: BuyerConcern; leftover: number; oldest: number | null }>(
    sql`SELECT 'questions' AS concern, COUNT(*) AS leftover, MIN(created_at) AS oldest
        FROM share_questions WHERE created_at < ${before}
        UNION ALL
        SELECT 'entries', COUNT(*), MIN(first_stored_at) FROM assumption_entries WHERE first_stored_at < ${before}
        UNION ALL
        SELECT 'opens', COUNT(*), MIN(first_stored_at) FROM calculator_opens WHERE first_stored_at < ${before}
        UNION ALL
        SELECT 'briefs', COUNT(*), MIN(first_stored_at) FROM champion_briefs WHERE first_stored_at < ${before}
        UNION ALL
        SELECT 'clocks', COUNT(*), MIN(first_stored_at) FROM buyer_content_clock WHERE ${unsavedClockWhere(before)}`,
  );
  return rows.map((row) => ({
    concern: row.concern,
    leftover: Number(row.leftover),
    oldest: row.oldest === null ? null : Number(row.oldest),
  }));
}
