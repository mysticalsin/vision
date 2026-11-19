import type { BuyerConcern, RetentionStore } from '@vision/core';
import { and, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import * as settingsRepo from './repos/settings.js';
import { UPLOAD_CLAIM_LEASE_MS } from './repos/uploads.js';
import * as uploadAbortRows from './repos/upload-aborts.js';
import {
  assumptionEntries,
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
export function createRetentionStore(db: Db): RetentionStore {
  async function deleteLimited(table: string, where: ReturnType<typeof sql>, limit: number) {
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
    deleteViewEvents: (before, limit) =>
      deleteLimited('view_events', sql`created_at < ${before}`, limit),
    deleteAuditLog: (before, limit) =>
      deleteLimited('audit_log', sql`created_at < ${before}`, limit),
    deleteReadNotifications: (before, limit) =>
      deleteLimited('notifications', sql`read_at IS NOT NULL AND read_at < ${before}`, limit),
    // Same marker as privacy erase; the id suffix keeps the unique (share, email) index satisfied.
    anonymiseEndedViewers: async (endedBefore, limit) => {
      const result = await db.run(
        sql`UPDATE viewers SET email = 'erased:' || id, domain = 'erased'
            WHERE rowid IN (SELECT rowid FROM viewers
                            WHERE email <> 'erased' AND email NOT LIKE 'erased:%'
                              AND share_id IN (${shareEndedBefore(endedBefore)}) LIMIT ${limit})`,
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
      const deleted = await db
        .delete(uploads)
        .where(
          and(
            inArray(uploads.id, [...ids]),
            isNull(uploads.completedAt),
            or(isNull(uploads.claimedAt), lte(uploads.claimedAt, at - UPLOAD_CLAIM_LEASE_MS)),
          ),
        )
        .returning({ id: uploads.id });
      return deleted.map((row) => row.id);
    },
    uploadAborts: {
      remember: (row) => uploadAbortRows.remember(db, row),
      rememberMany: (rows) => uploadAbortRows.rememberMany(db, rows),
      dropCapped: (now, limit) => uploadAbortRows.dropCapped(db, now, limit),
      lease: (limit, now) => uploadAbortRows.lease(db, limit, now),
      forgetLeased: (ids, claimedAt) => uploadAbortRows.forgetLeased(db, ids, claimedAt),
      releaseLeased: (ids, claimedAt) => uploadAbortRows.releaseLeased(db, ids, claimedAt),
      dropLeased: (ids, claimedAt) => uploadAbortRows.dropLeased(db, ids, claimedAt),
    },
    purgeBuyerConcern: (concern, before, limit) => purgeBuyerConcern(db, concern, before, limit),
    observeBuyerBacklog: (before) => observeBuyerBacklog(db, before),
    purgeUnsavedClocks: (before, limit) => purgeUnsavedClocks(db, before, limit),
  };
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

async function purgeUnsavedClocks(db: Db, before: number, limit: number): Promise<number> {
  const where = unsavedClockWhere(before);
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
): Promise<number> {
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
  await db.batch([
    db.delete(buyerContentClock).where(clockWhere),
    db.delete(content).where(rowWhere),
  ]);
  return 0;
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
