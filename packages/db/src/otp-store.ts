import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { OtpChallenge, OtpScope, OtpStore } from '@vision/core';
import type { Db } from './client.js';
import { otpChallenges } from './schema.js';

type Row = typeof otpChallenges.$inferSelect;

function toChallenge(row: Row): OtpChallenge {
  // Queries always filter on a core purpose; 'admin_link' rows belong to another flow.
  if (row.purpose === 'admin_link')
    throw new Error(`otp_challenges: unexpected purpose on ${row.id}`);
  return { ...row, purpose: row.purpose };
}

function inScope(scope: OtpScope) {
  return and(
    eq(otpChallenges.purpose, scope.purpose),
    eq(otpChallenges.email, scope.email),
    scope.shareId === null
      ? isNull(otpChallenges.shareId)
      : eq(otpChallenges.shareId, scope.shareId),
  );
}

export function createOtpStore(db: Db): OtpStore {
  return {
    async create(challenge) {
      await db.insert(otpChallenges).values(challenge);
    },

    async invalidateActive(scope, at) {
      await db
        .update(otpChallenges)
        .set({ consumedAt: at })
        .where(and(inScope(scope), isNull(otpChallenges.consumedAt)));
    },

    async replaceActive(scope, challenge) {
      await db.batch([
        db
          .update(otpChallenges)
          .set({ consumedAt: challenge.createdAt })
          .where(and(inScope(scope), isNull(otpChallenges.consumedAt))),
        db.insert(otpChallenges).values(challenge),
      ]);
    },

    async findLatestActive(scope) {
      const [row] = await db
        .select()
        .from(otpChallenges)
        .where(and(inScope(scope), isNull(otpChallenges.consumedAt)))
        .orderBy(desc(otpChallenges.createdAt), desc(otpChallenges.id))
        .limit(1);
      return row ? toChallenge(row) : null;
    },

    async incrementAttempts(id) {
      const [row] = await db
        .update(otpChallenges)
        .set({ attempts: sql`${otpChallenges.attempts} + 1` })
        .where(eq(otpChallenges.id, id))
        .returning({ attempts: otpChallenges.attempts });
      if (!row) throw new Error(`otp_challenges: no such challenge ${id}`);
      return row.attempts;
    },

    async consume(id, at) {
      const rows = await db
        .update(otpChallenges)
        .set({ consumedAt: at })
        .where(
          and(
            eq(otpChallenges.id, id),
            isNull(otpChallenges.consumedAt),
            gt(otpChallenges.expiresAt, at),
          ),
        )
        .returning({ id: otpChallenges.id });
      return rows.length === 1;
    },
  };
}
