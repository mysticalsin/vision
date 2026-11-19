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
/** Each abandoned upload costs a storage call, so a run handles at most 4 x 25 of them; the rest wait a day. */
export const UPLOAD_PURGE_BATCH = 25;
export const UPLOAD_PURGE_MAX_BATCHES = 4;

/** A calendar month is approximated as 30.44 days (365.25 / 12); exact month arithmetic is not worth a date library. */
export const MONTH_MS = 30.44 * DAY_MS;

/**
 * Rows per statement, and statements per job per run. 11 jobs x 80 statements = 880 (plus one settings read; the upload purge adds at most 8)
 * is 881. The upload job adds at most 17 (five abort-retry statements, then four batches of a list, a delete,
 * and a remember-insert) for 898. That is past the buyer start, so a full upload job leaves the buyer purge
 * for the next day. The cap is 900.
 * A bigger backlog drains over the following days. Erasure is a separate request and is not under this cap.
 */
export const RETENTION_BATCH = 500;
export const MAX_BATCHES_PER_TABLE = 80;
/** Buyer questions, calculator rows, and brief text. A fixed 90 × 24 hours, not `retentionMonths`. */
export const BUYER_RETENTION_MS = 90 * DAY_MS;
/**
 * Knowledge items have no expiry. The daily job does not delete them.
 * An administrator delete is the only removal.
 */
export const KNOWLEDGE_RETENTION = 'keep-until-deleted' as const;
/** One run interval. A leftover older than 90 days plus this is overdue. */
export const BUYER_OVERDUE_GRACE_MS = DAY_MS;
/** Buyer purge starts only when the earlier jobs have issued this many statements or fewer. */
export const BUYER_PURGE_START_AFTER = 889;
/** Do not start a statement that would take the running total past this. */
export const STATEMENT_HARD_STOP = 899;

export const BUYER_CONCERNS = ['questions', 'entries', 'opens', 'briefs'] as const;
export type BuyerConcern = (typeof BUYER_CONCERNS)[number];

export interface BuyerBacklog {
  concern: BuyerConcern | 'clocks';
  leftover: number;
  oldest: number | null;
}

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
    at: number,
    limit: number,
  ): Promise<{ id: string; key: string; r2UploadId: string | null; createdBy: string | null }[]>;
  /** Deletes those uploads only while they are still incomplete and not held by a live claim at `at`. */
  deleteAbandonedUploads(ids: readonly string[], at: number): Promise<readonly string[]>;
  /** Pending multipart aborts. The retry rule lives in `multipart-abort.ts`. */
  uploadAborts: UploadAbortMemory;
  /**
   * One concern: two deletes in one batch (the content-free clock rows for the due keys, then those content rows).
   * Selection is inside each DELETE. Returns how many content rows went.
   */
  purgeBuyerConcern(concern: BuyerConcern, before: number, limit: number): Promise<number>;
  /** One statement. Counts and oldest `first_stored_at` per concern. No values, bodies, or answers. */
  observeBuyerBacklog(before: number): Promise<BuyerBacklog[]>;
  /**
   * One statement. Clock rows older than `before` whose content row is already gone, or was never saved.
   * A clock that still has its content is left for that concern's delete.
   */
  purgeUnsavedClocks(before: number, limit: number): Promise<number>;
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

async function drain(
  deleteBatch: (limit: number) => Promise<number>,
  issued: { n: number },
): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES_PER_TABLE; i += 1) {
    issued.n += 1;
    const n = await deleteBatch(RETENTION_BATCH);
    total += n;
    if (n < RETENTION_BATCH) break;
  }
  return total;
}

/** Deletes the rows the lease still allows, then aborts storage only for those ids. A failed abort is remembered. */
async function purgeAbandonedUploads(
  deps: RetentionDeps,
  before: number,
  now: number,
  issued: { n: number },
): Promise<number> {
  if (deps.storage) {
    // Count the worst case (drop, lease, and up to three finish statements) so the buyer job stays inside 900.
    issued.n += 5;
    await retryUploadAborts(
      {
        storage: deps.storage,
        memory: deps.store.uploadAborts,
        log: deps.log,
        now,
      },
      UPLOAD_ABORT_RETRY_BATCH,
    );
  }
  let total = 0;
  for (let i = 0; i < UPLOAD_PURGE_MAX_BATCHES; i += 1) {
    issued.n += 1;
    const batch = await deps.store.listAbandonedUploads(before, now, UPLOAD_PURGE_BATCH);
    if (batch.length === 0) break;
    issued.n += 1;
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
    if (pending.length > 0) {
      issued.n += 1;
      await deps.store.uploadAborts.rememberMany(pending);
    }
    total += removed.length;
    if (batch.length < UPLOAD_PURGE_BATCH) break;
  }
  return total;
}

export interface BuyerPurgeOutcome {
  issued: number;
  skipped: boolean;
  overdue: boolean;
  backlog: BuyerBacklog[];
}

/**
 * Four concerns, oldest first, each as two deletes. One shared observation. Not a second scheduler.
 * A row is due when its first-stored time is strictly older than 90 × 24 hours. Erasure does not call this.
 */
export async function purgeBuyerRoomRecords(
  store: RetentionStore,
  now: number,
  issued: number,
  log?: RetentionDeps['log'],
): Promise<BuyerPurgeOutcome> {
  if (issued > BUYER_PURGE_START_AFTER) {
    log?.('retention.buyer_purge_skipped', { issued });
    return { issued, skipped: true, overdue: false, backlog: [] };
  }
  const before = now - BUYER_RETENTION_MS;
  let next = issued;
  for (const concern of BUYER_CONCERNS) {
    if (next + 2 > STATEMENT_HARD_STOP) {
      log?.('retention.buyer_purge_skipped', { issued: next });
      return { issued: next, skipped: true, overdue: false, backlog: [] };
    }
    next += 2;
    await store.purgeBuyerConcern(concern, before, RETENTION_BATCH);
  }
  if (next + 1 > STATEMENT_HARD_STOP) {
    log?.('retention.buyer_purge_skipped', { issued: next });
    return { issued: next, skipped: true, overdue: false, backlog: [] };
  }
  next += 1;
  await store.purgeUnsavedClocks(before, RETENTION_BATCH);
  if (next + 1 > STATEMENT_HARD_STOP) {
    log?.('retention.buyer_purge_skipped', { issued: next });
    return { issued: next, skipped: true, overdue: false, backlog: [] };
  }
  next += 1;
  const backlog = await store.observeBuyerBacklog(before);
  const overdueAt = now - BUYER_RETENTION_MS - BUYER_OVERDUE_GRACE_MS;
  const overdue = backlog.filter((row) => row.oldest !== null && row.oldest < overdueAt);
  for (const row of overdue) {
    log?.('retention.overdue', {
      concern: row.concern,
      leftover: row.leftover,
      oldest: row.oldest,
    });
  }
  return { issued: next, skipped: false, overdue: overdue.length > 0, backlog };
}

/**
 * Purges data past its retention (daily cron). Each table is drained in bounded batches; a failing table is
 * logged by name and skipped so the others still run, and the run then fails so the cron shows the error.
 */
export async function runRetention(deps: RetentionDeps, now: number): Promise<RetentionResult> {
  const { store, log } = deps;
  const months = resolveRetentionMonths(await store.retentionSetting());
  const eventsBefore = retentionCutoff(now, months);
  const issued = { n: 1 };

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
      result[table] = await drain(deleteBatch, issued);
    } catch (err) {
      failed.push(table);
      // The class name only: messages from the database can quote row content.
      log?.('retention.failed', { table, error: err instanceof Error ? err.name : typeof err });
    }
  }
  try {
    result.abandonedUploads = await purgeAbandonedUploads(
      deps,
      now - ABANDONED_UPLOAD_RETENTION_MS,
      now,
      issued,
    );
  } catch (err) {
    failed.push('abandonedUploads');
    log?.('retention.failed', {
      table: 'abandonedUploads',
      error: err instanceof Error ? err.name : typeof err,
    });
  }
  let backlog: BuyerBacklog[] = [];
  try {
    const buyer = await purgeBuyerRoomRecords(store, now, issued.n, log);
    issued.n = buyer.issued;
    backlog = buyer.backlog;
    if (buyer.skipped || buyer.overdue) failed.push('buyerRoom');
  } catch (err) {
    failed.push('buyerRoom');
    log?.('retention.failed', {
      table: 'buyerRoom',
      error: err instanceof Error ? err.name : typeof err,
    });
  }
  if (failed.length > 0) throw new Error(`retention failed for: ${failed.join(', ')}`);
  log?.('retention.done', { ...result, buyerBacklog: backlog });
  return result;
}
