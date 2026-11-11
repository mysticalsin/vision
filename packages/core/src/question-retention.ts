/** Buyer questions are kept for 90 days from `created_at`, then deleted. Exact milliseconds, not the 30.44-day month. */
export const QUESTION_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Deletes per statement, and statements per run. Nine statements plus one audit insert fit beside the daily
 * retention job and stay under 900 D1 statements (that job uses at most 889).
 */
export const QUESTION_PURGE_BATCH = 500;
export const QUESTION_PURGE_MAX_BATCHES = 9;

/** A question created at this instant is exactly 90 days old and is kept. Older ones go. */
export function questionCutoff(now: number): number {
  return now - QUESTION_RETENTION_MS;
}

/** What the purge needs from the database. The delete returns how many rows it removed, never their text. */
export interface QuestionPurgeStore {
  deleteExpiredQuestions(before: number, limit: number): Promise<number>;
  /** Counts only. The store must not be handed question or answer text. */
  recordQuestionPurge(deleted: number, at: number): Promise<void>;
}

/**
 * Deletes questions created before the cutoff, at most one batch at a time, and records the count when any went.
 * A second call finds nothing left from the first and writes no further audit row.
 */
export async function runQuestionPurge(
  store: QuestionPurgeStore,
  now: number,
): Promise<{ deleted: number }> {
  const before = questionCutoff(now);
  let deleted = 0;
  for (let i = 0; i < QUESTION_PURGE_MAX_BATCHES; i += 1) {
    const n = await store.deleteExpiredQuestions(before, QUESTION_PURGE_BATCH);
    deleted += n;
    if (n < QUESTION_PURGE_BATCH) break;
  }
  if (deleted > 0) await store.recordQuestionPurge(deleted, now);
  return { deleted };
}
