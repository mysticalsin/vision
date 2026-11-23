import { mkdir, rm } from 'node:fs/promises';

/** One process-wide lock. The region mapping is a single versioned row. */
const LOCK = '/tmp/vision-e2e-mapping.lock';

/**
 * The region mapping is one row for the whole service. Each save takes the next
 * version number. Repeat-each gives each repeat its own worker, so a serial
 * describe does not stop two repeats publishing that row at once. The page would
 * then show the other save. Callers hold this lock from the save through the read.
 */
export async function withMappingLock<T>(body: () => Promise<T>): Promise<T> {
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
