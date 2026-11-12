import { newId } from './ids.js';
import type { Storage } from './ports.js';
import { uploadKeyPrefix } from './storage-keys.js';

/** The R2 binding throws a plain Error. NoSuchUpload is only this sentence, plus code 10024, inside the message. */
export function isMissingMultipart(err: unknown): boolean {
  return (
    err instanceof Error && err.message.includes('The specified multipart upload does not exist.')
  );
}

export interface PendingUploadAbort {
  id: string;
  key: string;
  r2UploadId: string;
  createdAt: number;
}

export interface UploadAbortMemory {
  remember(row: PendingUploadAbort): Promise<void>;
  list(limit: number): Promise<{ id: string; key: string; r2UploadId: string }[]>;
  forget(id: string): Promise<void>;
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

/** Aborts the multipart. A missing upload is done. Any other failure is stored for the next retention run. */
export async function abortOrRemember(
  deps: Omit<UploadAbortDeps, 'memory'> & { memory: Pick<UploadAbortMemory, 'remember'> },
  target: { key: string; r2UploadId: string },
): Promise<void> {
  try {
    await deps.storage.abortMultipart(target.key, target.r2UploadId);
  } catch (err) {
    if (isMissingMultipart(err)) return;
    await deps.memory.remember({
      id: newId(deps.now),
      key: target.key,
      r2UploadId: target.r2UploadId,
      createdAt: deps.now,
    });
    const [event, data] = abortFailure(err, target.key, target.r2UploadId);
    deps.log?.(event, data);
  }
}

/**
 * Retries pending aborts. Clears a row when the abort succeeds or storage reports the multipart missing.
 * A later failure leaves the row for the next run and does not insert another one.
 */
export async function retryUploadAborts(deps: UploadAbortDeps, limit: number): Promise<number> {
  const pending = await deps.memory.list(limit);
  let cleared = 0;
  for (const row of pending) {
    try {
      await deps.storage.abortMultipart(row.key, row.r2UploadId);
      await deps.memory.forget(row.id);
      cleared += 1;
    } catch (err) {
      if (isMissingMultipart(err)) {
        await deps.memory.forget(row.id);
        cleared += 1;
        continue;
      }
      const [event, data] = abortFailure(err, row.key, row.r2UploadId);
      deps.log?.(event, data);
    }
  }
  return cleared;
}
