import type { RetentionStore } from '@vision/core';
import { and, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import * as settingsRepo from './repos/settings.js';
import { UPLOAD_CLAIM_LEASE_MS } from './repos/uploads.js';
import * as uploadAbortsRepo from './repos/upload-aborts.js';
import { uploads } from './schema.js';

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
    listAbandonedUploads: (before, limit) =>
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
            or(isNull(uploads.claimedAt), lt(uploads.claimedAt, before)),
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
      remember: (row) => uploadAbortsRepo.remember(db, row),
      rememberMany: (rows) => uploadAbortsRepo.rememberMany(db, rows),
      dropCapped: (now, limit) => uploadAbortsRepo.dropCapped(db, now, limit),
      lease: (limit, now) => uploadAbortsRepo.lease(db, limit, now),
      forgetLeased: (ids, at) => uploadAbortsRepo.forgetLeased(db, ids, at),
      releaseLeased: (ids, at) => uploadAbortsRepo.releaseLeased(db, ids, at),
      dropLeased: (ids, at) => uploadAbortsRepo.dropLeased(db, ids, at),
    },
  };
}
