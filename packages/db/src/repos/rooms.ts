import {
  applyTransition,
  loadQuestionThread,
  newId,
  sha256Hex,
  OPEN_QUESTIONS_PER_VIEWER,
  transitionQuestionThread,
  type ConsentReceipt,
  type RightsChannel,
  type RightsFacts,
  type TransitionLog,
} from '@vision/core';
import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import {
  assumptionEntries,
  auditLog,
  buyerContentClock,
  calculatorOpens,
  championBriefs,
  shareQuestions,
  shareRecipients,
  shares,
  videoRights,
  videos,
  viewEvents,
  viewStats,
  viewerConsents,
  viewers,
} from '../schema.js';
import { auditInsert, type AuditEntry } from './audit.js';

const questionLog: TransitionLog = (event, data) => {
  console.warn(event, data);
};

async function questionRow(db: Db, shareId: string, questionId: string) {
  const [row] = await db
    .select({ status: shareQuestions.status, viewerId: shareQuestions.viewerId })
    .from(shareQuestions)
    .where(and(eq(shareQuestions.id, questionId), eq(shareQuestions.shareId, shareId)))
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------- rights

export type VideoRightsRow = typeof videoRights.$inferSelect;

export const factsOf = (row: VideoRightsRow): RightsFacts => ({
  status: row.status,
  audience: row.audience,
  channels: row.channels,
  expiresAt: row.expiresAt,
  reviewDueAt: row.reviewDueAt,
});

export async function rightsOf(db: Db, videoId: string): Promise<VideoRightsRow | null> {
  const [row] = await db
    .select()
    .from(videoRights)
    .where(eq(videoRights.videoId, videoId))
    .limit(1);
  return row ?? null;
}

/** D1 allows 100 bound parameters per statement: id-list reads stay well below that. */
const IN_SLICE = 50;

/** Rights records of the videos among `videoIds` that have one. */
export async function rightsFor(db: Db, videoIds: readonly string[]) {
  const result = new Map<string, VideoRightsRow>();
  const unique = [...new Set(videoIds)];
  for (let i = 0; i < unique.length; i += IN_SLICE) {
    const part = unique.slice(i, i + IN_SLICE);
    const rows = await db.select().from(videoRights).where(inArray(videoRights.videoId, part));
    for (const row of rows) result.set(row.videoId, row);
  }
  return result;
}

export interface RightsInput {
  status: VideoRightsRow['status'];
  audience: VideoRightsRow['audience'];
  channels: RightsChannel[];
  evidenceSource: string | null;
  evidenceDate: number | null;
  caveats: string | null;
  approvedVersionId: string | null;
  reviewDueAt: number | null;
  expiresAt: number | null;
  ownerRole: string | null;
}

/** Replaces the record (every field as given) with its audit row in one batch. */
export async function putRights(
  db: Db,
  input: { videoId: string; rights: RightsInput; by: string; at: number; audit: AuditEntry },
): Promise<void> {
  const values = { ...input.rights, updatedAt: input.at, updatedBy: input.by };
  await db.batch([
    db
      .insert(videoRights)
      .values({ videoId: input.videoId, ...values })
      .onConflictDoUpdate({ target: videoRights.videoId, set: values }),
    auditInsert(db, input.audit),
  ]);
}

// ---------------------------------------------------------------- access

export async function isInvited(db: Db, shareId: string, email: string): Promise<boolean> {
  const [row] = await db
    .select({ email: shareRecipients.email })
    .from(shareRecipients)
    .where(and(eq(shareRecipients.shareId, shareId), eq(shareRecipients.email, email)))
    .limit(1);
  return row !== undefined;
}

// ---------------------------------------------------------------- questions

const questionColumns = {
  id: shareQuestions.id,
  videoId: shareQuestions.videoId,
  videoTitle: videos.title,
  body: shareQuestions.body,
  status: shareQuestions.status,
  answer: shareQuestions.answer,
  answeredAt: shareQuestions.answeredAt,
  resolvedAt: shareQuestions.resolvedAt,
  createdAt: shareQuestions.createdAt,
};

/**
 * Adds a question unless the viewer already has `OPEN_QUESTIONS_PER_VIEWER` open ones on this link (checked in the
 * insert itself, so concurrent posts cannot pass it together). Null when refused.
 */
export async function askQuestion(
  db: Db,
  input: { shareId: string; viewerId: string; videoId: string | null; body: string; at: number },
): Promise<string | null> {
  const id = newId(input.at);
  const rows = await db.all<{ id: string }>(sql`
    INSERT INTO share_questions (id, share_id, viewer_id, video_id, body, status, created_at)
    SELECT ${id}, ${input.shareId}, ${input.viewerId}, ${input.videoId}, ${input.body}, 'open', ${input.at}
    WHERE (SELECT COUNT(*) FROM share_questions
           WHERE share_id = ${input.shareId} AND viewer_id = ${input.viewerId} AND status = 'open') < ${OPEN_QUESTIONS_PER_VIEWER}
    RETURNING id`);
  return rows[0]?.id ?? null;
}

/** One viewer's own questions on one link, oldest first. Other viewers of the same link never see them. */
export async function questionsOfViewer(db: Db, shareId: string, viewerId: string) {
  return db
    .select(questionColumns)
    .from(shareQuestions)
    .leftJoin(videos, eq(videos.id, shareQuestions.videoId))
    .where(and(eq(shareQuestions.shareId, shareId), eq(shareQuestions.viewerId, viewerId)))
    .orderBy(shareQuestions.createdAt, shareQuestions.id);
}

/** Every question on a link with who asked it (the verified address), oldest first, for its staff. */
export async function questionsOfShare(db: Db, shareId: string, limit: number) {
  return db
    .select({ ...questionColumns, askedBy: viewers.email })
    .from(shareQuestions)
    .innerJoin(viewers, eq(viewers.id, shareQuestions.viewerId))
    .leftJoin(videos, eq(videos.id, shareQuestions.videoId))
    .where(eq(shareQuestions.shareId, shareId))
    .orderBy(shareQuestions.createdAt, shareQuestions.id)
    .limit(limit);
}

/** Batched question counts per share id (uses the covering share_id index). */
export async function questionCountsForShares(
  db: Db,
  shareIds: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const unique = [...new Set(shareIds)];
  for (let i = 0; i < unique.length; i += IN_SLICE) {
    const part = unique.slice(i, i + IN_SLICE);
    const rows = await db
      .select({ shareId: shareQuestions.shareId, n: sql<number>`count(*)` })
      .from(shareQuestions)
      .where(inArray(shareQuestions.shareId, part))
      .groupBy(shareQuestions.shareId);
    for (const row of rows) counts.set(row.shareId, Number(row.n ?? 0));
  }
  return counts;
}

interface AnswerQuestionInput {
  shareId: string;
  questionId: string;
  answer: string;
  by: string;
  at: number;
  audit: AuditEntry;
}

type LoadedQuestion = {
  status: (typeof shareQuestions.$inferSelect)['status'];
  viewerId: string;
};

/**
 * Records (or replaces) the answer when the row still has the status that was loaded.
 * With no `loadedStatus`, that is the status read here. With `loadedStatus`, that is the
 * status the caller already showed, and a newer status is left untouched.
 * The audit row commits with the update. False when the question is missing, already
 * resolved, or its status is not the one this call matched.
 */
export async function answerQuestion(
  db: Db,
  input: AnswerQuestionInput,
  loadedStatus?: LoadedQuestion['status'],
): Promise<boolean> {
  const existing = await questionRow(db, input.shareId, input.questionId);
  if (!existing) return false;
  const snapshot =
    loadedStatus === undefined ? existing : { status: loadedStatus, viewerId: existing.viewerId };
  return answerLoadedQuestion(db, input, snapshot);
}

/**
 * Applies an answer from a row already loaded. The update matches `existing.status`,
 * so a row that changed after the read is left untouched.
 */
export async function answerLoadedQuestion(
  db: Db,
  input: AnswerQuestionInput,
  existing: LoadedQuestion,
): Promise<boolean> {
  const current = loadQuestionThread(existing.status);
  const decision = transitionQuestionThread(current, { type: 'answer' });
  if (!decision.ok) {
    applyTransition(current, decision, questionLog);
    return false;
  }
  const where = and(
    eq(shareQuestions.id, input.questionId),
    eq(shareQuestions.shareId, input.shareId),
    eq(shareQuestions.status, existing.status),
  );
  const a = input.audit;
  const [updated] = await db.batch([
    db
      .update(shareQuestions)
      .set({
        answer: input.answer,
        status: decision.state.status,
        answeredBy: input.by,
        answeredAt: input.at,
      })
      .where(where)
      .returning({ id: shareQuestions.id }),
    // Written only when the update above took effect (same batch, so both or neither commit).
    db.insert(auditLog).select(
      sql`SELECT ${newId(a.at)}, ${a.actorType}, ${a.actorId ?? null}, ${a.action}, ${a.targetType ?? null},
                 ${a.targetId ?? null}, ${a.metadata ? JSON.stringify(a.metadata) : null}, ${a.ipPrefix ?? null}, ${a.at}
          WHERE EXISTS (SELECT 1 FROM share_questions
                        WHERE id = ${input.questionId} AND share_id = ${input.shareId}
                          AND status = 'answered' AND answered_at = ${input.at} AND answered_by = ${input.by})`,
    ),
  ]);
  return updated.length > 0;
}

/** Only the asking viewer, and only once answered: the buyer, not the seller, decides it is resolved. */
export async function resolveQuestion(
  db: Db,
  input: { shareId: string; viewerId: string; questionId: string; at: number },
): Promise<boolean> {
  const existing = await questionRow(db, input.shareId, input.questionId);
  if (!existing) return false;
  const current = loadQuestionThread(existing.status);
  const decision = transitionQuestionThread(current, {
    type: 'resolve',
    askingViewer: existing.viewerId === input.viewerId,
  });
  if (!decision.ok) {
    applyTransition(current, decision, questionLog);
    return false;
  }
  const rows = await db
    .update(shareQuestions)
    .set({ status: decision.state.status, resolvedAt: input.at })
    .where(
      and(
        eq(shareQuestions.id, input.questionId),
        eq(shareQuestions.shareId, input.shareId),
        eq(shareQuestions.viewerId, input.viewerId),
        eq(shareQuestions.status, 'answered'),
      ),
    )
    .returning({ id: shareQuestions.id });
  return rows.length > 0;
}

// ---------------------------------------------------------------- consent

export async function latestConsent(db: Db, viewerId: string): Promise<ConsentReceipt | null> {
  const [row] = await db
    .select({ analytics: viewerConsents.analytics, policyVersion: viewerConsents.policyVersion })
    .from(viewerConsents)
    .where(eq(viewerConsents.viewerId, viewerId))
    .orderBy(desc(viewerConsents.decidedAt), desc(viewerConsents.id))
    .limit(1);
  return row ?? null;
}

export async function recordConsent(
  db: Db,
  input: { viewerId: string; analytics: boolean; policyVersion: string; at: number },
): Promise<void> {
  const current = await latestConsent(db, input.viewerId);
  // A repeat of the current receipt is not a new decision. Past rows are never updated.
  if (current?.policyVersion === input.policyVersion && current.analytics === input.analytics)
    return;
  const receipt = db.insert(viewerConsents).values({
    id: newId(input.at),
    viewerId: input.viewerId,
    analytics: input.analytics,
    policyVersion: input.policyVersion,
    decidedAt: input.at,
  });
  // Allow only appends the receipt. A denial appends it, records the erasure, replaces this
  // viewer's earlier visit time with the deny time, and deletes the watch history and this
  // viewer's calculator entries, open marks, brief text, and those clocks, in one batch.
  // Question rows stay for the 90-day purge. The receipt is first, so a play in the gap cannot
  // write those rows back. The visit-time write is before the deletes: if a later statement fails,
  // the time, the receipt and the audit roll back together, and a retry is not treated as a repeat.
  if (input.analytics) {
    await receipt;
    return;
  }
  const viewerIdHash = await sha256Hex(input.viewerId);
  await db.batch([
    receipt,
    auditInsert(db, {
      actorType: 'viewer',
      actorId: viewerIdHash,
      action: 'viewer.watch_erasure',
      targetType: 'viewer',
      targetId: viewerIdHash,
      metadataSql: sql`(SELECT json_object(
        'viewerIdHash', ${viewerIdHash},
        'viewEvents', (SELECT COUNT(*) FROM view_events WHERE viewer_id = ${input.viewerId}),
        'viewStats', (SELECT COUNT(*) FROM view_stats WHERE viewer_id = ${input.viewerId})
      ))`,
      at: input.at,
    }),
    db.update(viewers).set({ lastSeenAt: input.at }).where(eq(viewers.id, input.viewerId)),
    db.delete(viewEvents).where(eq(viewEvents.viewerId, input.viewerId)),
    db.delete(viewStats).where(eq(viewStats.viewerId, input.viewerId)),
    db.delete(buyerContentClock).where(sql`
      (kind = 'entry' AND key IN (
        SELECT share_id || ':' || viewer_id || ':' || assumption_id
        FROM assumption_entries WHERE viewer_id = ${input.viewerId}
      ))
      OR (kind = 'open' AND key IN (
        SELECT share_id || ':' || viewer_id FROM calculator_opens WHERE viewer_id = ${input.viewerId}
      ))
      OR (kind = 'brief' AND key IN (
        SELECT share_id || ':' || viewer_id FROM champion_briefs WHERE viewer_id = ${input.viewerId}
      ))
    `),
    db.delete(assumptionEntries).where(eq(assumptionEntries.viewerId, input.viewerId)),
    db.delete(calculatorOpens).where(eq(calculatorOpens.viewerId, input.viewerId)),
    db.delete(championBriefs).where(eq(championBriefs.viewerId, input.viewerId)),
  ]);
}

export async function listConsentReceipts(
  db: Db,
  f: { limit: number; cursor?: { at: number; id: string } },
) {
  const rows = await db
    .select({
      id: viewerConsents.id,
      decidedAt: viewerConsents.decidedAt,
      analytics: viewerConsents.analytics,
      policyVersion: viewerConsents.policyVersion,
      viewerId: viewerConsents.viewerId,
      shareId: viewers.shareId,
      shareTitle: shares.title,
      email: viewers.email,
    })
    .from(viewerConsents)
    .innerJoin(viewers, eq(viewers.id, viewerConsents.viewerId))
    .innerJoin(shares, eq(shares.id, viewers.shareId))
    .where(
      f.cursor
        ? or(
            lt(viewerConsents.decidedAt, f.cursor.at),
            and(eq(viewerConsents.decidedAt, f.cursor.at), lt(viewerConsents.id, f.cursor.id)),
          )
        : undefined,
    )
    .orderBy(desc(viewerConsents.decidedAt), desc(viewerConsents.id))
    .limit(f.limit + 1);
  const items = rows.slice(0, f.limit).map((row) => ({
    id: row.id,
    decidedAt: row.decidedAt,
    analytics: row.analytics,
    policyVersion: row.policyVersion,
    viewerId: row.viewerId,
    shareId: row.shareId,
    shareTitle: row.shareTitle,
    ...(row.email ? { email: row.email } : {}),
  }));
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: rows.length > f.limit && last ? { at: last.decidedAt, id: last.id } : null,
  };
}
