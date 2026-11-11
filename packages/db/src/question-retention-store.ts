import type { QuestionPurgeStore } from '@vision/core';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { recordAudit } from './repos/audit.js';

/**
 * Deletes expired `share_questions` rows (body and answer together) and writes a count-only audit row.
 * One statement per batch, the same shape as the other retention deletes.
 */
export function createQuestionPurgeStore(db: Db): QuestionPurgeStore {
  return {
    deleteExpiredQuestions: async (before, limit) => {
      const result = await db.run(
        sql`DELETE FROM share_questions WHERE rowid IN (SELECT rowid FROM share_questions WHERE created_at < ${before} LIMIT ${limit})`,
      );
      return result.meta.changes;
    },
    recordQuestionPurge: (deleted, at) =>
      recordAudit(db, {
        actorType: 'system',
        action: 'questions.purge',
        metadata: { deleted },
        at,
      }),
  };
}
