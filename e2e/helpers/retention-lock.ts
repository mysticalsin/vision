import { mkdir, rm } from 'node:fs/promises';

/** One process-wide lock. Retention is a single saved value, so two specs must not write it together. */
const LOCK = '/tmp/vision-e2e-retention.lock';

/**
 * Retention is one row for the whole service (`retentionMonths`), not per user.
 * Repeat-each gives each repeat its own worker, so a serial describe does not stop two
 * repeats writing that row at once. Callers hold this lock for the whole read-modify-restore.
 */
export async function withRetentionLock<T>(body: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      await mkdir(LOCK);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  try {
    return await body();
  } finally {
    await rm(LOCK, { recursive: true, force: true });
  }
}
