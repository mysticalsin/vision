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

    async replaceActive(challenge) {
      // One D1 batch is one transaction: the invalidate cannot commit without the insert,
      // and a second caller cannot run between them.
      const scope = {
        purpose: challenge.purpose,
        email: challenge.email,
        shareId: challenge.shareId,
      };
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

    async findActive(scope) {
      const rows = await db
        .select()
        .from(otpChallenges)
        .where(and(inScope(scope), isNull(otpChallenges.consumedAt)))
        .orderBy(desc(otpChallenges.createdAt), desc(otpChallenges.id));
      return rows.map(toChallenge);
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

    async incrementOpenAttempts(scope, now) {
      return db
        .update(otpChallenges)
        .set({ attempts: sql`${otpChallenges.attempts} + 1` })
        .where(
          and(inScope(scope), isNull(otpChallenges.consumedAt), gt(otpChallenges.expiresAt, now)),
        )
        .returning({
          id: otpChallenges.id,
          attempts: otpChallenges.attempts,
          codeHash: otpChallenges.codeHash,
        });
    },

    async consume(id, at) {
      const rows = await db
        .update(otpChallenges)
        .set({ consumedAt: at })
        .where(and(eq(otpChallenges.id, id), isNull(otpChallenges.consumedAt)))
        .returning({ id: otpChallenges.id });
      return rows.length === 1;
    },

    async consumeOpen(scope, matchedIds, at) {
      if (matchedIds.length === 0) return [];
      // MATERIALIZED freezes the match before the update. Without it, consuming the matched
      // row could make the EXISTS check fail for the rows that should go with it, or a row
      // inserted after the match was spent could be consumed in its place.
      const share =
        scope.shareId === null ? sql`share_id IS NULL` : sql`share_id = ${scope.shareId}`;
      const ids = sql.join(
        matchedIds.map((id) => sql`${id}`),
        sql`, `,
      );
      const rows = await db.all<{ id: string }>(sql`
        WITH still_open AS MATERIALIZED (
          SELECT id FROM otp_challenges
          WHERE id IN (${ids})
            AND consumed_at IS NULL
            AND purpose = ${scope.purpose}
            AND email = ${scope.email}
            AND ${share}
        )
        UPDATE otp_challenges
        SET consumed_at = ${at}
        WHERE purpose = ${scope.purpose}
          AND email = ${scope.email}
          AND ${share}
          AND consumed_at IS NULL
          AND EXISTS (SELECT 1 FROM still_open)
        RETURNING id
      `);
      return rows.map((row) => row.id);
    },
  };
}
