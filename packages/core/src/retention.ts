import { DEFAULT_RETENTION_MONTHS, MAX_RETENTION_MONTHS, MIN_RETENTION_MONTHS } from './audit.js';
import {
  pendingAbort,
  retryUploadAborts,
  UPLOAD_ABORT_RETRY_BATCH,
  type UploadAbortMemory,
} from './multipart-abort.js';
import type { Clock, Storage } from './ports.js';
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
 * plus at most 8 list/delete statements for abandoned uploads, is 889 when no multipart is retried.
 * A run that has storage also retries pending aborts: one capped drop, one lease, up to three finish
 * statements, and one remember-insert per batch (4). That is 9 more, so the earlier jobs can reach 898.
 * The buyer purge then reserves 10, so the hard stop is 908. A live run then writes three audit statements.
 * The worst case with storage before scope decisions is 911 (902 without storage).
 * Scope decisions drain after the buyer purge, at most 80 statements more, so the counted worst case is 991.
 * recomputeAll then runs in the same invocation and is not part of that 991.
 * D1 allows 1000 queries per invocation on Workers Paid and 50 on Free
 * (https://developers.cloudflare.com/d1/platform/limits/). A db.batch() counts as one query.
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
/**
 * Open until Tony sets a period. Until then, facts and bids stay until deleted.
 * The daily job does not delete them. Same working rule as knowledge.
 */
export const FACT_RETENTION = 'keep-until-deleted' as const;
export const BID_RETENTION = 'keep-until-deleted' as const;
/** One run interval. A leftover older than 90 days plus this is overdue. */
export const BUYER_OVERDUE_GRACE_MS = DAY_MS;
/** Buyer purge starts only when the earlier jobs have issued this many statements or fewer. */
export const BUYER_PURGE_START_AFTER = 898;
/** Do not start a statement that would take the running total past this. */
export const STATEMENT_HARD_STOP = 908;
/**
 * Scope decisions are deleted after 902 days (the non-storage retention worst case).
 * The clock is `computed_at`. The table has no created column.
 */
export const SCOPE_DECISION_RETENTION_DAYS = 902;
export const SCOPE_DECISION_RETENTION_MS = SCOPE_DECISION_RETENTION_DAYS * DAY_MS;

/**
 * Plain Worker var `RETENTION_PURGE`. Matching trims whitespace and ignores case.
 * Unset, blank, and `on` run the purge. `dry-run` counts and deletes nothing.
 * `off` skips it. Any other non-empty value fails closed: the purge is skipped.
 */
export function retentionPurgeMode(value: string | undefined): 'on' | 'off' | 'dry-run' {
  const raw = normalisedPurgeValue(value);
  if (raw === '' || raw === 'on') return 'on';
  if (raw === 'dry-run') return 'dry-run';
  return 'off';
}

/** Why a scheduled purge is skipped. Null when the purge runs. The raw var is not returned. */
export function retentionSkipReason(
  value: string | undefined,
): 'kill_switch' | 'unrecognised_mode' | null {
  const raw = normalisedPurgeValue(value);
  if (raw === '' || raw === 'on' || raw === 'dry-run') return null;
  if (raw === 'off') return 'kill_switch';
  return 'unrecognised_mode';
}

function normalisedPurgeValue(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? '';
}

export const BUYER_CONCERNS = ['questions', 'entries', 'opens', 'briefs'] as const;
export type BuyerConcern = (typeof BUYER_CONCERNS)[number];

/** What Privacy and security says. The same clock as `BUYER_RETENTION_MS`. Production schedules the job at 03:00 UTC. */
export const BUYER_ROOM_PURGE_NOTICE =
  'Buyer room data older than 90 days is purged at 00:00 BRT (03:00 UTC) on the production schedule. Development and end-to-end environments do not schedule that purge.';

/** One audit row per retention run. Counts only: no row body, address, or id. */
export const RETENTION_RUN_ACTION = 'retention.run';

export const RETENTION_COUNT_KEYS = [
  'otpChallenges',
  'sessions',
  'viewerSessions',
  'rateLimits',
  'devOutbox',
  'viewEvents',
  'auditLog',
  'readNotifications',
  'viewersAnonymised',
  'shareRecipients',
  'endedShareSessions',
  'abandonedUploads',
  'questions',
  'entries',
  'opens',
  'briefs',
  'clocks',
  'scopeDecisions',
] as const;

export type RetentionCountKey = (typeof RETENTION_COUNT_KEYS)[number];
export type RetentionRunCounts = Record<RetentionCountKey, number>;

export interface RetentionRunAudit {
  startedAt: number;
  endedAt: number;
  /** `ok`, `running`, or the error's class name. Never the message. */
  outcome: string;
  counts: RetentionRunCounts;
  /** Tables whose purge threw. Omitted when none did. */
  failed?: readonly string[];
}

/** A scheduled run still marked running after this is treated as interrupted. */
export const RETENTION_RUN_MAX_MS = 15 * 60 * 1000;

export function retentionRunAppearance(
  run: Pick<RetentionRunAudit, 'outcome' | 'startedAt'>,
  now: number,
): 'ok' | 'running' | 'interrupted' | 'failed' {
  if (run.outcome === 'running') {
    return now - run.startedAt > RETENTION_RUN_MAX_MS ? 'interrupted' : 'running';
  }
  return run.outcome === 'ok' ? 'ok' : 'failed';
}

const RUN_OUTCOME = /^(ok|[A-Za-z_$][A-Za-z0-9_$]*)$/;

/** The allowlisted run, or null when the stored document is not one. Extra keys are dropped. */
export function retentionRunFromMetadata(metadata: unknown): RetentionRunAudit | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const body = metadata as Record<string, unknown>;
  if (typeof body['startedAt'] !== 'number' || !Number.isFinite(body['startedAt'])) return null;
  if (typeof body['endedAt'] !== 'number' || !Number.isFinite(body['endedAt'])) return null;
  if (typeof body['outcome'] !== 'string' || !RUN_OUTCOME.test(body['outcome'])) return null;
  if (!body['counts'] || typeof body['counts'] !== 'object') return null;
  const raw = body['counts'] as Record<string, unknown>;
  const counts = {} as RetentionRunCounts;
  for (const key of RETENTION_COUNT_KEYS) {
    const value = raw[key];
    // Rows written before scope decisions were purged have no such count.
    if (value === undefined && key === 'scopeDecisions') {
      counts[key] = 0;
      continue;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
    counts[key] = value;
  }
  const failed = failedTables(body['failed']);
  return {
    startedAt: body['startedAt'],
    endedAt: body['endedAt'],
    outcome: body['outcome'],
    counts,
    ...(failed.length > 0 ? { failed } : {}),
  };
}

function failedTables(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set<string>([...RETENTION_COUNT_KEYS, 'buyerRoom']);
  return value.filter((item): item is string => typeof item === 'string' && allowed.has(item));
}

export interface BuyerPurgeCount {
  content: number;
  clocks: number;
}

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
  /**
   * Deletes those uploads only while they are still incomplete and not held by a live claim at `at`.
   * Resolves to the ids removed. A dry run resolves to the ids it would remove.
   */
  deleteAbandonedUploads(ids: readonly string[], at: number): Promise<readonly string[]>;
  /** Pending multipart aborts. The retry rule lives in `multipart-abort.ts`; these are its statements. */
  uploadAborts: UploadAbortMemory;
  /**
   * One concern: two deletes in one batch (the content-free clock rows for the due keys, then those content rows).
   * Selection is inside each DELETE. Returns how many content rows and clock rows went.
   */
  purgeBuyerConcern(concern: BuyerConcern, before: number, limit: number): Promise<BuyerPurgeCount>;
  /** One statement. Counts and oldest `first_stored_at` per concern. No values, bodies, or answers. */
  observeBuyerBacklog(before: number): Promise<BuyerBacklog[]>;
  /**
   * One statement. Clock rows older than `before` whose content row is already gone, or was never saved.
   * A clock that still has its content is left for that concern's delete.
   */
  purgeUnsavedClocks(before: number, limit: number): Promise<number>;
  /**
   * Scope decisions whose `computed_at` is strictly older than `before`.
   * A row at `before` is kept.
   */
  deleteScopeDecisions(before: number, limit: number): Promise<number>;
  /** One statement. Opens the run as `running` before any live delete. */
  beginRetentionRun(audit: RetentionRunAudit): Promise<void>;
  /** One statement. The run's times, outcome, and counts. No row body, address, or id. */
  recordRetentionRun(audit: RetentionRunAudit): Promise<void>;
}

export interface RetentionDeps {
  store: RetentionStore;
  /** Where abandoned multipart uploads are aborted. Without it only the rows are purged. */
  storage?: Pick<Storage, 'abortMultipart'>;
  /** Receives table names and counts only, never row content. */
  log?: (event: string, data: Record<string, unknown>) => void;
  /**
   * Report the rows that match and delete nothing. The store must be in dry-run too,
   * or its delete methods still run.
   */
  dryRun?: boolean;
  /** Tests pass a buyer result. The cron leaves this unset. */
  buyerPurge?: typeof purgeBuyerRoomRecords;
  /** Read again for the audit's end. When absent, the end is `now`. */
  clock?: Clock;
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
  scopeDecisions: number;
}

async function drain(
  deleteBatch: (limit: number) => Promise<number>,
  issued: { n: number },
): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES_PER_TABLE; i += 1) {
    issued.n += 1;
    let n: number;
    try {
      n = await deleteBatch(RETENTION_BATCH);
    } catch (err) {
      throw new CommittedBatchError(total, errorClassOf(err));
    }
    total += n;
    if (n < RETENTION_BATCH) break;
  }
  return total;
}

/** Deletes the rows the lease still allows, then aborts storage only for those ids. A failed abort is remembered and does not put the row back. */
async function purgeAbandonedUploads(
  deps: RetentionDeps,
  before: number,
  now: number,
  issued: { n: number },
): Promise<number> {
  if (deps.storage && !deps.dryRun) {
    // Count the worst case (drop, lease, and up to three finish statements) so the buyer job stays inside the hard stop.
    issued.n += 5;
    await retryUploadAborts(
      { storage: deps.storage, memory: deps.store.uploadAborts, log: deps.log, now },
      UPLOAD_ABORT_RETRY_BATCH,
    );
  }
  let total = 0;
  try {
    for (let i = 0; i < UPLOAD_PURGE_MAX_BATCHES; i += 1) {
      issued.n += 1;
      const batch = await deps.store.listAbandonedUploads(before, now, UPLOAD_PURGE_BATCH);
      if (batch.length === 0) break;
      issued.n += 1;
      const removed = await deps.store.deleteAbandonedUploads(
        batch.map((upload) => upload.id),
        now,
      );
      const removedIds = new Set(removed);
      total += removed.length;
      if (!deps.dryRun && deps.storage) {
        const pending = [];
        for (const upload of batch) {
          if (upload.r2UploadId === null || !removedIds.has(upload.id)) continue;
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
      }
      if (batch.length < UPLOAD_PURGE_BATCH) break;
    }
  } catch (err) {
    throw new CommittedBatchError(total, errorClassOf(err));
  }
  return total;
}

export interface BuyerPurgeCounts {
  questions: number;
  entries: number;
  opens: number;
  briefs: number;
  clocks: number;
}

export interface BuyerPurgeOutcome {
  issued: number;
  skipped: boolean;
  overdue: boolean;
  backlog: BuyerBacklog[];
  counts: BuyerPurgeCounts;
  /** Set when a buyer statement threw. The message is not copied into the audit. */
  error: unknown;
}

function emptyBuyerCounts(): BuyerPurgeCounts {
  return { questions: 0, entries: 0, opens: 0, briefs: 0, clocks: 0 };
}

function zeroCounts(): RetentionRunCounts {
  return {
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
    questions: 0,
    entries: 0,
    opens: 0,
    briefs: 0,
    clocks: 0,
    scopeDecisions: 0,
  };
}

function buyerStop(
  issued: number,
  counts: BuyerPurgeCounts,
  error: unknown = null,
): BuyerPurgeOutcome {
  return { issued, skipped: error === null, overdue: false, backlog: [], counts, error };
}

const ERROR_CLASS = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function errorClassOf(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  return ERROR_CLASS.test(name) ? name : 'Error';
}

/** A later batch threw. `committed` is the row count of the batches that already finished. */
class CommittedBatchError extends Error {
  readonly committed: number;

  constructor(committed: number, errorClass: string) {
    super('retention batch failed');
    this.name = errorClass;
    this.committed = committed;
  }
}

/** The audit insert failed. The message is fixed so a database error cannot carry row text out. */
export class RetentionAuditError extends Error {
  readonly errorClass: string;

  constructor(errorClass: string) {
    super('retention audit failed');
    this.name = 'RetentionAuditError';
    this.errorClass = errorClass;
  }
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
  const counts = emptyBuyerCounts();
  if (issued > BUYER_PURGE_START_AFTER) {
    log?.('retention.buyer_purge_skipped', { issued });
    return buyerStop(issued, counts);
  }
  const before = now - BUYER_RETENTION_MS;
  let next = issued;
  for (const concern of BUYER_CONCERNS) {
    if (next + 2 > STATEMENT_HARD_STOP) {
      log?.('retention.buyer_purge_skipped', { issued: next });
      return buyerStop(next, counts);
    }
    next += 2;
    try {
      const purged = await store.purgeBuyerConcern(concern, before, RETENTION_BATCH);
      counts[concern] += purged.content;
      counts.clocks += purged.clocks;
    } catch (err) {
      return buyerStop(next, counts, err);
    }
  }
  if (next + 1 > STATEMENT_HARD_STOP) {
    log?.('retention.buyer_purge_skipped', { issued: next });
    return buyerStop(next, counts);
  }
  next += 1;
  try {
    counts.clocks += await store.purgeUnsavedClocks(before, RETENTION_BATCH);
  } catch (err) {
    return buyerStop(next, counts, err);
  }
  if (next + 1 > STATEMENT_HARD_STOP) {
    log?.('retention.buyer_purge_skipped', { issued: next });
    return buyerStop(next, counts);
  }
  next += 1;
  let backlog: BuyerBacklog[];
  try {
    backlog = await store.observeBuyerBacklog(before);
  } catch (err) {
    return buyerStop(next, counts, err);
  }
  const overdueAt = now - BUYER_RETENTION_MS - BUYER_OVERDUE_GRACE_MS;
  const overdue = backlog.filter((row) => row.oldest !== null && row.oldest < overdueAt);
  for (const row of overdue) {
    log?.('retention.overdue', {
      concern: row.concern,
      leftover: row.leftover,
      oldest: row.oldest,
    });
  }
  return {
    issued: next,
    skipped: false,
    overdue: overdue.length > 0,
    backlog,
    counts,
    error: null,
  };
}

/**
 * Purges data past its retention (daily cron). Each table is drained in bounded batches; a failing table is
 * logged by name and skipped so the others still run, and the run then fails so the cron shows the error.
 */
function auditFailure(log: RetentionDeps['log'], err: unknown, phase: 'begin' | 'finish'): never {
  log?.('retention.audit_failed', { error: errorClassOf(err), phase });
  throw new RetentionAuditError(errorClassOf(err));
}

export async function runRetention(deps: RetentionDeps, now: number): Promise<RetentionResult> {
  const { store, log } = deps;
  if (!deps.dryRun) {
    try {
      await store.beginRetentionRun({
        startedAt: now,
        endedAt: now,
        outcome: 'running',
        counts: zeroCounts(),
      });
    } catch (err) {
      auditFailure(log, err, 'begin');
    }
  }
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
    scopeDecisions: 0,
  };
  const failed: string[] = [];
  let failureClass: string | null = null;
  const noteFailure = (err: unknown) => {
    if (failureClass === null) failureClass = errorClassOf(err);
  };
  for (const [table, deleteBatch] of jobs) {
    try {
      result[table] = await drain(deleteBatch, issued);
    } catch (err) {
      if (err instanceof CommittedBatchError) result[table] = err.committed;
      failed.push(table);
      noteFailure(err);
      // The class name only: messages from the database can quote row content.
      log?.('retention.failed', { table, error: errorClassOf(err) });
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
    if (err instanceof CommittedBatchError) result.abandonedUploads = err.committed;
    failed.push('abandonedUploads');
    noteFailure(err);
    log?.('retention.failed', { table: 'abandonedUploads', error: errorClassOf(err) });
  }
  let backlog: BuyerBacklog[] = [];
  let buyerCounts = emptyBuyerCounts();
  try {
    const buyer = await (deps.buyerPurge ?? purgeBuyerRoomRecords)(store, now, issued.n, log);
    issued.n = buyer.issued;
    backlog = buyer.backlog;
    buyerCounts = buyer.counts;
    if (buyer.error) {
      failed.push('buyerRoom');
      noteFailure(buyer.error);
      log?.('retention.failed', { table: 'buyerRoom', error: errorClassOf(buyer.error) });
    } else if (buyer.skipped || buyer.overdue) {
      failed.push('buyerRoom');
    }
  } catch (err) {
    failed.push('buyerRoom');
    noteFailure(err);
    log?.('retention.failed', { table: 'buyerRoom', error: errorClassOf(err) });
  }
  // After the buyer reserve, so a full decision backlog does not skip those deletes.
  // Same batch size and batch cap as the other drains. A throw keeps the committed
  // count, logs the error class only, and the run fails with the other tables.
  try {
    result.scopeDecisions = await drain(
      (limit) => store.deleteScopeDecisions(now - SCOPE_DECISION_RETENTION_MS, limit),
      issued,
    );
  } catch (err) {
    if (err instanceof CommittedBatchError) result.scopeDecisions = err.committed;
    failed.push('scopeDecisions');
    noteFailure(err);
    log?.('retention.failed', { table: 'scopeDecisions', error: errorClassOf(err) });
  }
  const outcome = failed.length > 0 ? (failureClass ?? 'Error') : 'ok';
  const counts = {
    otpChallenges: result.otpChallenges,
    sessions: result.sessions,
    viewerSessions: result.viewerSessions,
    rateLimits: result.rateLimits,
    devOutbox: result.devOutbox,
    viewEvents: result.viewEvents,
    auditLog: result.auditLog,
    readNotifications: result.readNotifications,
    viewersAnonymised: result.viewersAnonymised,
    shareRecipients: result.shareRecipients,
    endedShareSessions: result.endedShareSessions,
    abandonedUploads: result.abandonedUploads,
    questions: buyerCounts.questions,
    entries: buyerCounts.entries,
    opens: buyerCounts.opens,
    briefs: buyerCounts.briefs,
    clocks: buyerCounts.clocks,
    scopeDecisions: result.scopeDecisions,
  };
  const recorded = {
    startedAt: now,
    endedAt: deps.clock?.now() ?? now,
    outcome,
    counts,
    ...(failed.length > 0 ? { failed } : {}),
  };
  if (deps.dryRun) {
    log?.('retention.dry_run', counts);
  } else {
    try {
      await store.recordRetentionRun({ ...recorded, outcome: 'running' });
      await store.recordRetentionRun(recorded);
    } catch (err) {
      // The class only. The database message can quote the row that was just purged.
      auditFailure(log, err, 'finish');
    }
  }
  if (failed.length > 0) throw new Error(`retention failed for: ${failed.join(', ')}`);
  if (!deps.dryRun) log?.('retention.done', { ...result, buyerBacklog: backlog });
  return result;
}
