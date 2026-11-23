import { runRetention, type Clock, type RetentionDeps, type RetentionResult } from '@vision/core';

/**
 * The daily job. A failure is logged by `runRetention` (table names only) and rethrown, so the cron run is
 * recorded as failed; the next run retries from where the data now stands.
 */
export function runScheduled(deps: RetentionDeps, clock: Clock): Promise<RetentionResult> {
  return runRetention({ ...deps, clock }, clock.now());
}
