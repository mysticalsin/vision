import { newId } from './ids.js';
import type { Storage } from './ports.js';
import { uploadKeyPrefix } from './storage-keys.js';

/** The R2 binding throws a plain Error. NoSuchUpload is only this sentence, plus code 10024, inside the message. */
export function isMissingMultipart(err: unknown): boolean {
  return (
    err instanceof Error && err.message.includes('The specified multipart upload does not exist.')
  );
}

/** Give up after this many failed retries. */
export const UPLOAD_ABORT_MAX_ATTEMPTS = 8;
/** Give up when the row is this old, even with attempts left. */
export const UPLOAD_ABORT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a retention run may hold a row. A second run skips it until this passes. */
export const UPLOAD_ABORT_LEASE_MS = 15 * 60 * 1000;
/** Rows leased, dropped, or finished per retention run. One statement each. */
export const UPLOAD_ABORT_RETRY_BATCH = 20;

export interface PendingUploadAbort {
  id: string;
  key: string;
  r2UploadId: string;
  createdAt: number;
  attempts: number;
  /** The uploading user's id. Never an email. */
  ownerId: string | null;
}

export interface CappedUploadAbort {
  id: string;
  key: string;
  r2UploadId: string;
  attempts: number;
  createdAt: number;
}

export interface LeasedUploadAbort extends CappedUploadAbort {
  claimedAt: number;
}

export interface UploadAbortMemory {
  remember(row: PendingUploadAbort): Promise<void>;
  /** One statement for up to 20 rows. */
  rememberMany(rows: readonly PendingUploadAbort[]): Promise<void>;
  /** Deletes rows already over the attempt cap or the age cap, skipping a live lease. One statement. */
  dropCapped(now: number, limit: number): Promise<CappedUploadAbort[]>;
  /**
   * Claims up to `limit` rows that are not over either cap and not live-leased.
   * `attempts` on the returned rows is the value after this claim, so a row is counted once.
   */
  lease(limit: number, now: number): Promise<LeasedUploadAbort[]>;
  forgetLeased(ids: readonly string[], claimedAt: number): Promise<void>;
  releaseLeased(ids: readonly string[], claimedAt: number): Promise<void>;
  dropLeased(ids: readonly string[], claimedAt: number): Promise<void>;
}

export interface UploadAbortDeps {
  storage: Pick<Storage, 'abortMultipart'>;
  memory: UploadAbortMemory;
  log?: ((event: string, data: Record<string, unknown>) => void) | undefined;
  now: number;
}

function abortFailure(err: unknown, key: string, uploadId: string) {
  return [
    'retention.uploadAbortFailed',
    {
      keyPrefix: uploadKeyPrefix(key),
      uploadId,
      error: err instanceof Error ? err.name : typeof err,
    },
  ] as const;
}

function dropped(row: { key: string; r2UploadId: string }, reason: 'attempts' | 'age') {
  return [
    'retention.uploadAbortDropped',
    {
      uploadId: row.r2UploadId,
      keyPrefix: uploadKeyPrefix(row.key),
      reason,
    },
  ] as const;
}

/**
 * Aborts the multipart. A missing upload is done. Any other failure returns the row to store.
 * The caller writes it, so a purge can insert the whole batch in one statement.
 */
export async function pendingAbort(
  deps: Omit<UploadAbortDeps, 'memory'>,
  target: { key: string; r2UploadId: string; ownerId: string | null },
): Promise<PendingUploadAbort | null> {
  try {
    await deps.storage.abortMultipart(target.key, target.r2UploadId);
    return null;
  } catch (err) {
    if (isMissingMultipart(err)) return null;
    const [event, data] = abortFailure(err, target.key, target.r2UploadId);
    deps.log?.(event, data);
    return {
      id: newId(deps.now),
      key: target.key,
      r2UploadId: target.r2UploadId,
      createdAt: deps.now,
      attempts: 0,
      ownerId: target.ownerId,
    };
  }
}

/** Aborts the multipart. A missing upload is done. Any other failure is stored for the next retention run. */
export async function abortOrRemember(
  deps: Omit<UploadAbortDeps, 'memory'> & { memory: Pick<UploadAbortMemory, 'remember'> },
  target: { key: string; r2UploadId: string; ownerId: string | null },
): Promise<void> {
  const row = await pendingAbort(deps, target);
  if (row) await deps.memory.remember(row);
}

/**
 * Retries pending aborts. A live lease is left alone. The object key stays on the row only while a later
 * retry will pass it to abort. Success, a missing upload, the 8th failed attempt, or an age of 7 days
 * deletes the row, key included. A later failure below that cap releases the lease and leaves the key.
 */
export async function retryUploadAborts(deps: UploadAbortDeps, limit: number): Promise<number> {
  const capped = await deps.memory.dropCapped(deps.now, limit);
  for (const row of capped) {
    const reason = row.attempts >= UPLOAD_ABORT_MAX_ATTEMPTS ? 'attempts' : 'age';
    const [event, data] = dropped(row, reason);
    deps.log?.(event, data);
  }
  const leased = await deps.memory.lease(limit, deps.now);
  const forget: string[] = [];
  const release: string[] = [];
  const drop: string[] = [];
  let cleared = capped.length;
  for (const row of leased) {
    try {
      await deps.storage.abortMultipart(row.key, row.r2UploadId);
      forget.push(row.id);
      cleared += 1;
    } catch (err) {
      if (isMissingMultipart(err)) {
        forget.push(row.id);
        cleared += 1;
        continue;
      }
      if (row.attempts >= UPLOAD_ABORT_MAX_ATTEMPTS) {
        drop.push(row.id);
        const [event, data] = dropped(row, 'attempts');
        deps.log?.(event, data);
        cleared += 1;
        continue;
      }
      release.push(row.id);
      const [event, data] = abortFailure(err, row.key, row.r2UploadId);
      deps.log?.(event, data);
    }
  }
  if (forget.length > 0) await deps.memory.forgetLeased(forget, deps.now);
  if (release.length > 0) await deps.memory.releaseLeased(release, deps.now);
  if (drop.length > 0) await deps.memory.dropLeased(drop, deps.now);
  return cleared;
}

/**
 * Abort multiparts whose keys an erase is about to drop. A failure is logged and not remembered:
 * remembering would put the subject's filename back.
 */
export async function abortForErase(
  deps: Pick<UploadAbortDeps, 'storage' | 'log'>,
  rows: readonly { key: string; r2UploadId: string }[],
): Promise<void> {
  for (const row of rows) {
    try {
      await deps.storage.abortMultipart(row.key, row.r2UploadId);
    } catch (err) {
      if (isMissingMultipart(err)) continue;
      deps.log?.('privacy.uploadAbortFailed', {
        keyPrefix: uploadKeyPrefix(row.key),
        uploadId: row.r2UploadId,
        error: err instanceof Error ? err.name : typeof err,
      });
    }
  }
}
