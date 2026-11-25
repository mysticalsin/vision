import { mkdir, rm } from 'node:fs/promises';

/** One lock. The bid list is shared by every spec on a server, and one of them expects it empty. */
const LOCK = '/tmp/vision-e2e-bids.lock';

/**
 * Hold this for the whole time a spec has a bid row. The pipeline spec reads "No bids"
 * before it creates its own, so another spec's row makes that read fail.
 */
export async function withBidLock<T>(body: () => Promise<T>): Promise<T> {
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
