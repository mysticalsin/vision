import { DEFAULT_RETENTION_MONTHS, MAX_RETENTION_MONTHS, MIN_RETENTION_MONTHS } from './audit.js';
import {
  pendingAbort,
  retryUploadAborts,
  UPLOAD_ABORT_RETRY_BATCH,
  type UploadAbortMemory,
} from './multipart-abort.js';
import type { Storage } from './ports.js';
import { SESSION_IDLE_MS } from './sessions.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Fixed windows for the short-lived tables (spec §11 and Global Constraints). */
export const OTP_RETENTION_MS = 24 * HOUR_MS;
export const RATE_LIMIT_RETENTION_MS = 24 * HOUR_MS;
export const DEV_OUTBOX_RETENTION_MS = 7 * DAY_MS;
export const READ_NOTIFICATION_RETENTION_MS = 90 * DAY_MS;
/** An upload never completed after this long is abandoned: its row (and the filename in it) and its parts go. */
export const ABANDONED_UPLOAD_RETENTION_MS = 7 * DAY_MS;
/**
 * Each abandoned upload costs a storage call and, when the abort fails, one value in that batch's remember-insert.
 * 20 keeps the insert within D1's 100 bound parameters. A run handles at most 4 x 20; the rest wait a day.
 */
export const UPLOAD_PURGE_BATCH = 20;
export const UPLOAD_PURGE_MAX_BATCHES = 4;

/** A calendar month is approximated as 30.44 days (365.25 / 12); exact month arithmetic is not worth a date library. */
export const MONTH_MS = 30.44 * DAY_MS;

/**
 * Rows per statement, and statements per job per run. 11 jobs x 80 statements = 880, plus one settings read,
 * plus at most 17 for the upload job (one capped delete, one lease, up to three finish statements, and 4 batches
 * of a list, a delete, and a remember-insert) is 898. That stays under 900 D1 statements per run. A bigger
 * backlog drains over the following days.
 */
export const RETENTION_BATCH = 500;
export const MAX_BATCHES_PER_TABLE = 80;

/** The stored `retentionMonths` setting when it is a whole number in range, else the default. */
export function resolveRetentionMonths(stored: unknown): number {
  return typeof stored === 'number' &&
    Number.isInteger(stored) &&
    stored >= MIN_RETENTION_MONTHS &&
    stored <= MAX_RETENTION_MONTHS
    ? stored
    : DEFAULT_RETENTION_MONTHS;
}

/** Rows older than this (epoch ms) are past a retention of `months`. */
export function retentionCutoff(now: number, months: number): number {
  return Math.round(now - months * MONTH_MS);
}

/**
 * What the retention job needs from storage. Every method deletes at most `limit` matching rows and returns how
 * many it deleted; a result below `limit` means nothing matching is left.
 */
export interface RetentionStore {
  /** The raw stored `retentionMonths` setting (undefined when never set). */
  retentionSetting(): Promise<unknown>;
  /** Codes created before `before`. */
  deleteOtpChallenges(before: number, limit: number): Promise<number>;
  /** Staff sessions with `expires_at <= now` or last seen at or before `idleBefore`. */
  deleteSessions(now: number, idleBefore: number, limit: number): Promise<number>;
  deleteViewerSessions(now: number, limit: number): Promise<number>;
  /** Rate-limit windows started before `before` (their keys can hold raw email addresses). */
  deleteRateLimits(before: number, limit: number): Promise<number>;
  deleteDevOutbox(before: number, limit: number): Promise<number>;
  /** Detail rows only; `view_stats` totals are kept. */
  deleteViewEvents(before: number, limit: number): Promise<number>;
  deleteAuditLog(before: number, limit: number): Promise<number>;
  /** Notifications whose `read_at` is before `before`; unread ones are kept. */
  deleteReadNotifications(before: number, limit: number): Promise<number>;
  /**
   * Viewers of screenings that ended (expired or revoked, whichever came first) before `endedBefore`: email and
   * domain are replaced by the `erased` marker, the row and its `view_stats` totals stay. Already-erased rows are
   * not touched, so a result below `limit` means none are left.
   */
  anonymiseEndedViewers(endedBefore: number, limit: number): Promise<number>;
  /** Invited addresses of screenings that ended before `endedBefore`. */
  deleteEndedShareRecipients(endedBefore: number, limit: number): Promise<number>;
  /** Viewer sessions of screenings that ended before `endedBefore` (a revoked screening's sessions outlive it). */
  deleteEndedShareViewerSessions(endedBefore: number, limit: number): Promise<number>;
  /** Uploads started before `before` that never completed (`completed_at` unset), at most `limit`. */
  listAbandonedUploads(
    before: number,
    limit: number,
  ): Promise<{ id: string; key: string; r2UploadId: string | null; createdBy: string | null }[]>;
  /** Deletes those uploads only while they are still incomplete and not held by a live claim at `at`. Resolves to the ids removed. */
  deleteAbandonedUploads(ids: readonly string[], at: number): Promise<readonly string[]>;
  /** Pending multipart aborts. The retry rule lives in `multipart-abort.ts`; these are its statements. */
  uploadAborts: UploadAbortMemory;
}

export interface RetentionDeps {
  store: RetentionStore;
  /** Where abandoned multipart uploads are aborted. Without it only the rows are purged. */
  storage?: Pick<Storage, 'abortMultipart'>;
  /** Receives table names and counts only, never row content. */
  log?: (event: string, data: Record<string, unknown>) => void;
}

export interface RetentionResult {
  otpChallenges: number;
  sessions: number;
  viewerSessions: number;
  rateLimits: number;
  devOutbox: number;
  viewEvents: number;
  auditLog: number;
  readNotifications: number;
  viewersAnonymised: number;
  shareRecipients: number;
  endedShareSessions: number;
  abandonedUploads: number;
}

async function drain(deleteBatch: (limit: number) => Promise<number>): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES_PER_TABLE; i += 1) {
    const n = await deleteBatch(RETENTION_BATCH);
    total += n;
    if (n < RETENTION_BATCH) break;
  }
  return total;
}

/** Deletes the rows the lease still allows, then aborts storage only for those ids. A failed abort does not put the row back. */
async function purgeAbandonedUploads(
  deps: RetentionDeps,
  before: number,
  now: number,
): Promise<number> {
  if (deps.storage) {
    // Yesterday's failed aborts. A failure in this same run waits for the next one.
    await retryUploadAborts(
      { storage: deps.storage, memory: deps.store.uploadAborts, log: deps.log, now },
      UPLOAD_ABORT_RETRY_BATCH,
    );
  }
  let total = 0;
  for (let i = 0; i < UPLOAD_PURGE_MAX_BATCHES; i += 1) {
    const batch = await deps.store.listAbandonedUploads(before, UPLOAD_PURGE_BATCH);
    if (batch.length === 0) break;
    const removed = await deps.store.deleteAbandonedUploads(
      batch.map((u) => u.id),
      now,
    );
    const removedIds = new Set(removed);
    const pending = [];
    for (const upload of batch) {
      if (upload.r2UploadId === null || !removedIds.has(upload.id) || !deps.storage) continue;
      const row = await pendingAbort(
        { storage: deps.storage, log: deps.log, now },
        { key: upload.key, r2UploadId: upload.r2UploadId, ownerId: upload.createdBy },
      );
      if (row) pending.push(row);
    }
    if (pending.length > 0) await deps.store.uploadAborts.rememberMany(pending);
    total += removed.length;
    if (batch.length < UPLOAD_PURGE_BATCH) break;
  }
  return total;
}

/**
 * Purges data past its retention (daily cron). Each table is drained in bounded batches; a failing table is
 * logged by name and skipped so the others still run, and the run then fails so the cron shows the error.
 */
export async function runRetention(deps: RetentionDeps, now: number): Promise<RetentionResult> {
  const { store, log } = deps;
  const months = resolveRetentionMonths(await store.retentionSetting());
  const eventsBefore = retentionCutoff(now, months);

  const jobs: [keyof RetentionResult, (limit: number) => Promise<number>][] = [
    ['otpChallenges', (l) => store.deleteOtpChallenges(now - OTP_RETENTION_MS, l)],
    ['sessions', (l) => store.deleteSessions(now, now - SESSION_IDLE_MS, l)],
    ['viewerSessions', (l) => store.deleteViewerSessions(now, l)],
    ['rateLimits', (l) => store.deleteRateLimits(now - RATE_LIMIT_RETENTION_MS, l)],
    ['devOutbox', (l) => store.deleteDevOutbox(now - DEV_OUTBOX_RETENTION_MS, l)],
    ['viewEvents', (l) => store.deleteViewEvents(eventsBefore, l)],
    ['auditLog', (l) => store.deleteAuditLog(eventsBefore, l)],
    [
      'readNotifications',
      (l) => store.deleteReadNotifications(now - READ_NOTIFICATION_RETENTION_MS, l),
    ],
    // Personal data of external people outlives their events otherwise: the viewer's address and the invite list
    // go with the screening they belonged to, on the same clock as the viewing events.
    ['viewersAnonymised', (l) => store.anonymiseEndedViewers(eventsBefore, l)],
    ['shareRecipients', (l) => store.deleteEndedShareRecipients(eventsBefore, l)],
    ['endedShareSessions', (l) => store.deleteEndedShareViewerSessions(eventsBefore, l)],
    // Upload filenames can name a customer; an upload nobody finished has no other owner.
    [
      'abandonedUploads',
      () => purgeAbandonedUploads(deps, now - ABANDONED_UPLOAD_RETENTION_MS, now),
    ],
  ];

  const result: RetentionResult = {
    otpChallenges: 0,
    sessions: 0,
    viewerSessions: 0,
    rateLimits: 0,
    devOutbox: 0,
    viewEvents: 0,
    auditLog: 0,
    readNotifications: 0,
    viewersAnonymised: 0,
    shareRecipients: 0,
    endedShareSessions: 0,
    abandonedUploads: 0,
  };
  const failed: string[] = [];
  for (const [table, deleteBatch] of jobs) {
    try {
      result[table] = await drain(deleteBatch);
    } catch (err) {
      failed.push(table);
      // The class name only: messages from the database can quote row content.
      log?.('retention.failed', { table, error: err instanceof Error ? err.name : typeof err });
    }
  }
  if (failed.length > 0) throw new Error(`retention failed for: ${failed.join(', ')}`);
  log?.('retention.done', { ...result });
  return result;
}
