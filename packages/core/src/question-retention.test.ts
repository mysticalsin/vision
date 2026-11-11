import { describe, expect, it } from 'vitest';
import {
  QUESTION_PURGE_BATCH,
  QUESTION_PURGE_MAX_BATCHES,
  QUESTION_RETENTION_MS,
  questionCutoff,
  runQuestionPurge,
  type QuestionPurgeStore,
} from './question-retention.js';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

describe('question retention', () => {
  it('keeps a question at 89 days 23 hours and deletes one 90 days and 1 ms old', () => {
    expect(QUESTION_RETENTION_MS).toBe(90 * DAY);
    const cutoff = questionCutoff(NOW);
    expect(NOW - (89 * DAY + 23 * HOUR) < cutoff).toBe(false);
    expect(NOW - 90 * DAY < cutoff).toBe(false);
    expect(NOW - 90 * DAY - 1 < cutoff).toBe(true);
  });

  it('deletes in bounded batches, then does nothing the next time', async () => {
    const calls: { before: number; limit: number }[] = [];
    const recorded: { deleted: number; at: number }[] = [];
    let left = QUESTION_PURGE_BATCH * QUESTION_PURGE_MAX_BATCHES + 1;
    const store: QuestionPurgeStore = {
      deleteExpiredQuestions: (before, limit) => {
        calls.push({ before, limit });
        const n = Math.min(left, limit);
        left -= n;
        return Promise.resolve(n);
      },
      recordQuestionPurge: (deleted, at) => {
        recorded.push({ deleted, at });
        return Promise.resolve();
      },
    };

    const first = await runQuestionPurge(store, NOW);
    expect(first.deleted).toBe(QUESTION_PURGE_BATCH * QUESTION_PURGE_MAX_BATCHES);
    expect(calls).toHaveLength(QUESTION_PURGE_MAX_BATCHES);
    expect(
      calls.every((c) => c.limit === QUESTION_PURGE_BATCH && c.before === questionCutoff(NOW)),
    ).toBe(true);
    expect(recorded).toEqual([{ deleted: first.deleted, at: NOW }]);
    expect(JSON.stringify(recorded)).not.toMatch(/body|answer|text/i);

    const second = await runQuestionPurge(store, NOW);
    expect(second.deleted).toBe(1);
    const third = await runQuestionPurge(store, NOW);
    expect(third.deleted).toBe(0);
    expect(recorded).toHaveLength(2);
  });
});
