import {
  findCustomerMention,
  PUBLISHABLE_VERSION_STATUSES,
  type Customer,
  type PublishSection,
} from '@vision/core';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { Db } from '../client.js';
import { decideVersion } from '../version-transition.js';
import {
  auditLog,
  detections,
  notifications,
  searchChunks,
  shareItems,
  shares,
  sourceFiles,
  uploads,
  users,
  videoAnalysis,
  videoCustomers,
  videos,
  videoUseCases,
  videoVersions,
} from '../schema.js';
import type { VideoSection, VideoStatus } from '../types.js';
import { auditInsert, auditInsertIf, type AuditEntry } from './audit.js';

/** Statements per D1 batch stay modest; rows per INSERT keep bound parameters well under 100. */
const USE_CASE_ROWS_PER_INSERT = 40;

// ---------------------------------------------------------------- list

export interface AdminVideoFilter {
  status?: VideoStatus;
  /** The state of the latest version (the one the list shows). */
  versionStatus?: 'processing' | 'needs_review' | 'failed';
  section?: VideoSection;
  q?: string;
  limit: number;
  cursor?: { at: number; id: string };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** Every video except tombstones (unless asked for), newest upload first, with its current version's state. */
export async function list(db: Db, f: AdminVideoFilter) {
  const conditions: (SQL | undefined)[] = [
    f.status ? eq(videos.status, f.status) : ne(videos.status, 'deleted'),
  ];
  if (f.section) conditions.push(eq(videos.section, f.section));
  if (f.versionStatus === 'processing') {
    // The admin list calls an upload that has not finished "Processing" as well.
    conditions.push(inArray(videoVersions.status, ['uploading', 'processing']));
  } else if (f.versionStatus) conditions.push(eq(videoVersions.status, f.versionStatus));
  if (f.q) conditions.push(sql`${videos.title} LIKE ${`%${escapeLike(f.q)}%`} ESCAPE '\\'`);
  if (f.cursor) {
    conditions.push(
      or(
        lt(videos.createdAt, f.cursor.at),
        and(eq(videos.createdAt, f.cursor.at), lt(videos.id, f.cursor.id)),
      ),
    );
  }
  const rows = await db
    .select({
      video: videos,
      versionNumber: videoVersions.number,
      versionStatus: videoVersions.status,
      versionError: videoVersions.error,
      pendingDetections: sql<number>`(SELECT count(*) FROM ${detections} WHERE ${detections.versionId} = ${videos.currentVersionId} AND ${detections.status} = 'pending')`,
    })
    .from(videos)
    .leftJoin(videoVersions, eq(videoVersions.id, videos.currentVersionId))
    .where(and(...conditions))
    .orderBy(desc(videos.createdAt), desc(videos.id))
    .limit(f.limit + 1);
  const items = rows.slice(0, f.limit);
  const last = items[items.length - 1];
  return {
    items: items.map((r) => ({
      ...r.video,
      currentVersion: r.versionStatus
        ? { number: r.versionNumber, status: r.versionStatus, error: r.versionError }
        : null,
      pendingDetections: Number(r.pendingDetections),
    })),
    nextCursor:
      rows.length > f.limit && last ? { at: last.video.createdAt, id: last.video.id } : null,
  };
}

// ---------------------------------------------------------------- review queue and summary

/** One page of the review queue. Callers cannot ask for an unbounded read. */
export const REVIEW_QUEUE_MAX = 100;

export interface ReviewQueueQuery {
  limit: number;
  /** Oldest-first position after the last row of the previous page. */
  cursor?: { at: number; id: string };
}

/**
 * Versions waiting for review: the latest version of every live video that is in `needs_review`, oldest first,
 * with how many of its detections are still pending, who uploaded it and whether it replaces a published version.
 * One page, then a cursor. The index is `video_versions(status, created_at, id)`.
 */
export async function reviewQueue(db: Db, page: ReviewQueueQuery) {
  const limit = Math.min(Math.max(1, Math.floor(page.limit) || 1), REVIEW_QUEUE_MAX);
  const rows = await db
    .select({
      videoId: videos.id,
      title: videos.title,
      versionId: videoVersions.id,
      versionNumber: videoVersions.number,
      posterKey: videoVersions.posterKey,
      uploadedAt: videoVersions.createdAt,
      uploadedByName: users.name,
      uploadedByEmail: users.email,
      published: videos.publishedVersionId,
      pending: sql<number>`(SELECT count(*) FROM ${detections} WHERE ${detections.versionId} = ${videoVersions.id} AND ${detections.status} = 'pending')`,
      total: sql<number>`(SELECT count(*) FROM ${detections} WHERE ${detections.versionId} = ${videoVersions.id})`,
    })
    .from(videos)
    .innerJoin(videoVersions, eq(videoVersions.id, videos.currentVersionId))
    .leftJoin(users, eq(users.id, videoVersions.createdBy))
    .where(
      and(
        ne(videos.status, 'deleted'),
        eq(videoVersions.status, 'needs_review'),
        page.cursor
          ? or(
              gt(videoVersions.createdAt, page.cursor.at),
              and(
                eq(videoVersions.createdAt, page.cursor.at),
                gt(videoVersions.id, page.cursor.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(asc(videoVersions.createdAt), asc(videoVersions.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items: items.map((r) => ({
      videoId: r.videoId,
      title: r.title,
      versionId: r.versionId,
      versionNumber: r.versionNumber,
      hasPoster: r.posterKey !== null,
      uploadedAt: r.uploadedAt,
      uploadedBy: r.uploadedByName ?? r.uploadedByEmail,
      isNewVersion: r.published !== null,
      pending: Number(r.pending),
      total: Number(r.total),
    })),
    nextCursor: rows.length > limit && last ? { at: last.uploadedAt, id: last.versionId } : null,
  };
}

/** The dashboard numbers: videos by the state of their latest version, published videos and live screenings. */
export async function summaryCounts(db: Db, now: number) {
  const [row] = await db
    .select({
      needsReview: sql<number>`count(*) FILTER (WHERE ${videoVersions.status} = 'needs_review')`,
      processing: sql<number>`count(*) FILTER (WHERE ${videoVersions.status} IN ('uploading', 'processing'))`,
      failed: sql<number>`count(*) FILTER (WHERE ${videoVersions.status} = 'failed')`,
      published: sql<number>`count(*) FILTER (WHERE ${videos.status} = 'published')`,
    })
    .from(videos)
    .leftJoin(videoVersions, eq(videoVersions.id, videos.currentVersionId))
    .where(ne(videos.status, 'deleted'));
  const [live] = await db
    .select({ n: sql<number>`count(*)` })
    .from(shares)
    .where(
      and(
        isNull(shares.revokedAt),
        or(isNull(shares.expiresAt), sql`${shares.expiresAt} > ${now}`),
      ),
    );
  return {
    needsReview: Number(row?.needsReview ?? 0),
    processing: Number(row?.processing ?? 0),
    failed: Number(row?.failed ?? 0),
    published: Number(row?.published ?? 0),
    screeningsActive: Number(live?.n ?? 0),
  };
}

/** The latest audit entries with the name (or email) of the person who acted. */
export async function recentActivity(db: Db, limit: number) {
  const rows = await db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      at: auditLog.createdAt,
      actorName: users.name,
      actorEmail: users.email,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
    at: r.at,
    actorName: r.actorName ?? r.actorEmail,
  }));
}

export async function listVersions(db: Db, videoId: string) {
  return db
    .select({
      id: videoVersions.id,
      number: videoVersions.number,
      status: videoVersions.status,
      error: videoVersions.error,
      durationMs: videoVersions.durationMs,
      width: videoVersions.width,
      height: videoVersions.height,
      sourceName: videoVersions.sourceName,
      sourceSize: videoVersions.sourceSize,
      createdAt: videoVersions.createdAt,
      createdBy: videoVersions.createdBy,
    })
    .from(videoVersions)
    .where(eq(videoVersions.videoId, videoId))
    .orderBy(desc(videoVersions.number));
}

export async function findVersion(db: Db, videoId: string, versionId: string) {
  const [row] = await db
    .select()
    .from(videoVersions)
    .where(and(eq(videoVersions.id, versionId), eq(videoVersions.videoId, videoId)))
    .limit(1);
  return row ?? null;
}

/** A version by id with the state of its video (for routes addressed by version id alone). */
export async function findVersionWithVideo(db: Db, versionId: string) {
  const [row] = await db
    .select({ version: videoVersions, videoStatus: videos.status })
    .from(videoVersions)
    .innerJoin(videos, eq(videos.id, videoVersions.videoId))
    .where(eq(videoVersions.id, versionId))
    .limit(1);
  return row ?? null;
}

export async function customerIdsOf(db: Db, videoId: string): Promise<string[]> {
  const rows = await db
    .select({ id: videoCustomers.customerId })
    .from(videoCustomers)
    .where(eq(videoCustomers.videoId, videoId));
  return rows.map((r) => r.id);
}

export async function useCaseIdsOf(db: Db, videoId: string): Promise<string[]> {
  const rows = await db
    .select({ id: videoUseCases.termId })
    .from(videoUseCases)
    .where(eq(videoUseCases.videoId, videoId));
  return rows.map((r) => r.id);
}

/** Ids of every search chunk of the video (all versions): the vector ids to remove when it is deleted. */
export async function chunkIdsOf(db: Db, videoId: string): Promise<string[]> {
  const rows = await db
    .select({ id: searchChunks.id })
    .from(searchChunks)
    .where(eq(searchChunks.videoId, videoId));
  return rows.map((r) => r.id);
}

export async function sourcesOf(db: Db, videoId: string) {
  return db
    .select({
      id: sourceFiles.id,
      name: sourceFiles.name,
      size: sourceFiles.size,
      createdAt: sourceFiles.createdAt,
    })
    .from(sourceFiles)
    .where(eq(sourceFiles.videoId, videoId))
    .orderBy(asc(sourceFiles.createdAt));
}

export async function pendingDetectionCount(db: Db, versionId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(detections)
    .where(and(eq(detections.versionId, versionId), eq(detections.status, 'pending')));
  return Number(row?.n ?? 0);
}

// ---------------------------------------------------------------- update

export interface VideoUpdate {
  title?: string;
  description?: string | null;
  serviceLineId?: string | null;
  offerId?: string | null;
  language?: string | null;
  ownerUserId?: string | null;
  /** Replaces the whole set when present. */
  useCaseIds?: string[];
  /**
   * `videos.updated_at` from the read. Required with `useCaseIds`: the set is replaced only while
   * that value still matches.
   */
  expectedUpdatedAt?: number;
}

/** Moves `updated_at` to `at` when the clock is ahead, and never backwards. */
const forwardUpdatedAt = (at: number) =>
  sql`CASE WHEN ${at} > updated_at THEN ${at} ELSE updated_at END`;

/**
 * Same as `forwardUpdatedAt`, except a clock that has not moved still steps by 1. Two use-case
 * saves that read the same timestamp cannot both match.
 */
const bumpedUpdatedAt = (at: number) =>
  sql`CASE WHEN ${at} > updated_at THEN ${at} ELSE updated_at + 1 END`;

export async function update(
  db: Db,
  videoId: string,
  changes: VideoUpdate,
  at: number,
  audit: AuditEntry,
): Promise<boolean> {
  const { useCaseIds, expectedUpdatedAt, ...columns } = changes;
  if (useCaseIds === undefined) {
    const statements = [
      db
        .update(videos)
        .set({ ...columns, updatedAt: forwardUpdatedAt(at) })
        .where(and(eq(videos.id, videoId), ne(videos.status, 'deleted'))),
      auditInsert(db, audit),
    ] as const;
    await db.batch([statements[0], statements[1]]);
    return true;
  }
  if (expectedUpdatedAt === undefined) return false;

  // Held for the whole batch: the use-case writes run before `updated_at` moves, so they see the
  // value the client read. A batch that loses the compare writes nothing, including the audit row.
  const guard = sql`EXISTS (SELECT 1 FROM videos WHERE id = ${videoId} AND updated_at = ${expectedUpdatedAt} AND status != 'deleted')`;
  const inserts = chunks(useCaseIds, USE_CASE_ROWS_PER_INSERT).map((part) => {
    const rows = sql.join(
      part.map((termId) => sql`SELECT ${videoId} AS video_id, ${termId} AS term_id`),
      sql` UNION ALL `,
    );
    return db
      .insert(videoUseCases)
      .select(sql`SELECT video_id, term_id FROM (${rows}) WHERE ${guard}`);
  });
  const statements = [
    db.delete(videoUseCases).where(and(eq(videoUseCases.videoId, videoId), guard)),
    ...inserts,
    auditInsertIf(db, audit, guard),
    db
      .update(videos)
      .set({ ...columns, updatedAt: bumpedUpdatedAt(at) })
      .where(
        and(
          eq(videos.id, videoId),
          ne(videos.status, 'deleted'),
          eq(videos.updatedAt, expectedUpdatedAt),
        ),
      )
      .returning({ id: videos.id }),
  ] as unknown as Parameters<Db['batch']>[0];
  const results = await db.batch(statements);
  const moved = results[results.length - 1] as { id: string }[];
  return moved.length > 0;
}

// ---------------------------------------------------------------- analysis edits

/**
 * Saves an admin's edit of the summary and/or chapters, keeps the summary's search chunk (`{versionId}:s`) in step,
 * and writes the audit entry, all in one batch. Resolves false when the version has no analysis.
 * Chunks are deleted and re-inserted, never updated in place, like every other chunk write.
 */
export async function updateAnalysis(
  db: Db,
  input: {
    videoId: string;
    versionId: string;
    summary?: string | null;
    chapters?: { startMs: number; title: string }[];
  },
  audit: AuditEntry,
): Promise<boolean> {
  const { versionId, videoId } = input;
  const [existing] = await db
    .select({ versionId: videoAnalysis.versionId })
    .from(videoAnalysis)
    .where(eq(videoAnalysis.versionId, versionId))
    .limit(1);
  if (!existing) return false;
  const chunkId = `${versionId}:s`;
  const set: Partial<typeof videoAnalysis.$inferInsert> = {};
  if (input.summary !== undefined) set.summary = input.summary;
  if (input.chapters !== undefined) set.chapters = input.chapters;
  await db.batch([
    db.update(videoAnalysis).set(set).where(eq(videoAnalysis.versionId, versionId)),
    ...(input.summary === undefined
      ? []
      : [
          db.delete(searchChunks).where(eq(searchChunks.id, chunkId)),
          ...(input.summary === null || input.summary.trim() === ''
            ? []
            : [
                db.insert(searchChunks).values({
                  id: chunkId,
                  videoId,
                  versionId,
                  kind: 'summary',
                  startMs: null,
                  endMs: null,
                  text: input.summary.trim(),
                }),
              ]),
        ]),
    auditInsert(db, audit),
  ]);
  return true;
}

// ---------------------------------------------------------------- publish

export interface PublishInput {
  video: { id: string };
  versionId: string;
  section: PublishSection;
  at: number;
  audit: AuditEntry;
}

export interface PublishResult {
  /** Shares that were flagged and notified because the video moved from Anonymised to Customers. */
  flaggedShareIds: string[];
}

/**
 * Publishes a version in ONE batch: video status/section/published version/time (always together), the version
 * becomes `ready`, `video_customers` is replaced from the confirmed detections as the database sees them at commit,
 * and the audit row is written. The safety rules are re-checked inside the database (video is not archived or
 * deleted; no pending detection; Anonymised has no confirmed detection, Customers has a linked one) and gate every
 * statement of the batch, so a detection resolved concurrently can never be published past, and a refused publish
 * leaves no audit row either. Resolves null when refused.
 *
 * Moving a video from Anonymised to Customers flags its live shares and notifies their creators and all admins,
 * all in SQL inside the same batch.
 */
export async function publish(db: Db, input: PublishInput): Promise<PublishResult | null> {
  const { versionId, section, at } = input;
  const videoId = input.video.id;

  const publishableVideo = sql`EXISTS (SELECT 1 FROM videos WHERE id = ${videoId}
    AND status IN ('processing', 'needs_review', 'published'))`;
  const noPending = sql`NOT EXISTS (SELECT 1 FROM detections WHERE version_id = ${versionId} AND status = 'pending')`;
  const confirmedLinked = sql`EXISTS (SELECT 1 FROM detections WHERE version_id = ${versionId}
    AND status = 'confirmed' AND matched_customer_id IS NOT NULL)`;
  const confirmedAny = sql`EXISTS (SELECT 1 FROM detections WHERE version_id = ${versionId}
    AND status = 'confirmed')`;
  const versionPublishable = sql`EXISTS (SELECT 1 FROM video_versions WHERE id = ${versionId}
    AND video_id = ${videoId} AND status IN (${sql.join(
      PUBLISHABLE_VERSION_STATUSES.map((s) => sql`${s}`),
      sql`, `,
    )}))`;
  // The rules, evaluated by the database. Every statement of the batch carries them, and nothing before the
  // final video UPDATE changes what they read, so the batch applies completely or not at all.
  const allowed = sql`${publishableVideo} AND ${noPending} AND ${section === 'customers' ? confirmedLinked : sql`NOT ${confirmedAny}`} AND ${versionPublishable}`;

  // Anonymised -> Customers, judged from the row at commit time.
  const reclassifying =
    section === 'customers'
      ? sql`EXISTS (SELECT 1 FROM videos WHERE id = ${videoId} AND section = 'anonymised' AND published_version_id IS NOT NULL)`
      : sql`0`;
  const liveShare = sql`s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ${at})
    AND s.id IN (SELECT share_id FROM share_items WHERE video_id = ${videoId})`;
  // For the response only; the flagging itself is the SQL below.
  const [current] = await db
    .select({ section: videos.section, published: videos.publishedVersionId })
    .from(videos)
    .where(eq(videos.id, videoId))
    .limit(1);
  const flaggedBefore =
    section === 'customers' && current?.section === 'anonymised' && current.published !== null
      ? await liveSharesOf(db, videoId, at)
      : [];

  const results = await db.batch([
    auditInsertIf(db, input.audit, allowed),
    db
      .update(videoVersions)
      .set({ status: 'ready', error: null })
      .where(and(eq(videoVersions.id, versionId), allowed)),
    db.delete(videoCustomers).where(and(eq(videoCustomers.videoId, videoId), allowed)),
    db.insert(videoCustomers).select(
      sql`SELECT DISTINCT ${videoId}, d.matched_customer_id FROM detections d
        WHERE d.version_id = ${versionId} AND d.status = 'confirmed' AND d.matched_customer_id IS NOT NULL
        AND ${allowed}`,
    ),
    // One notification per (share, creator or active admin), none that already exists for that share and video.
    db.insert(notifications).select(
      sql`SELECT upper(hex(randomblob(13))), r.user_id, 'share_flagged',
          json_object('shareId', r.share_id, 'videoId', ${videoId}), ${at}, NULL
        FROM (
          SELECT s.created_by AS user_id, s.id AS share_id FROM shares s WHERE ${liveShare}
          UNION
          SELECT u.id, s.id FROM shares s CROSS JOIN users u
            WHERE u.role = 'admin' AND u.disabled_at IS NULL AND ${liveShare}
        ) r
        WHERE ${allowed} AND ${reclassifying}
        AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = r.user_id AND n.kind = 'share_flagged'
          AND json_extract(n.payload, '$.shareId') = r.share_id AND json_extract(n.payload, '$.videoId') = ${videoId})`,
    ),
    db
      .update(shares)
      .set({ flaggedAt: at })
      .where(
        and(
          sql`${shares.revokedAt} IS NULL AND (${shares.expiresAt} IS NULL OR ${shares.expiresAt} > ${at})`,
          inArray(
            shares.id,
            db
              .select({ id: shareItems.shareId })
              .from(shareItems)
              .where(eq(shareItems.videoId, videoId)),
          ),
          allowed,
          reclassifying,
        ),
      ),
    db
      .update(videos)
      .set({
        status: 'published',
        section,
        publishedVersionId: versionId,
        publishedAt: at,
        archivedAt: null,
        updatedAt: at,
      })
      .where(and(eq(videos.id, videoId), allowed))
      .returning({ id: videos.id }),
  ]);
  // The video UPDATE is the last statement; it applied only if the rules held.
  const moved = results[results.length - 1] as { id: string }[];
  return moved.length > 0 ? { flaggedShareIds: flaggedBefore.map((s) => s.id) } : null;
}

/** Shares that contain the video and can still be opened (not revoked, not expired); informational. */
async function liveSharesOf(db: Db, videoId: string, at: number) {
  return db
    .select({ id: shares.id })
    .from(shares)
    .innerJoin(shareItems, eq(shareItems.shareId, shares.id))
    .where(
      and(
        eq(shareItems.videoId, videoId),
        isNull(shares.revokedAt),
        or(isNull(shares.expiresAt), sql`${shares.expiresAt} > ${at}`),
      ),
    );
}

// ---------------------------------------------------------------- archive

/** published -> archived. Resolves false when the video was not published. */
export function archive(db: Db, videoId: string, at: number, audit: AuditEntry): Promise<boolean> {
  return transition(
    db,
    videoId,
    'published',
    { status: 'archived', archivedAt: at, updatedAt: at },
    audit,
  );
}

/** archived -> published (only a video that has a published version). Resolves false otherwise. */
export function unarchive(
  db: Db,
  videoId: string,
  at: number,
  audit: AuditEntry,
): Promise<boolean> {
  return transition(
    db,
    videoId,
    'archived',
    { status: 'published', archivedAt: null, updatedAt: at },
    audit,
    sql`${videos.publishedVersionId} IS NOT NULL`,
  );
}

/** One guarded status change; the audit row (written first, under the same precondition) exists only if it applies. */
async function transition(
  db: Db,
  videoId: string,
  from: VideoStatus,
  set: Partial<typeof videos.$inferInsert>,
  audit: AuditEntry,
  extra?: SQL,
): Promise<boolean> {
  const precondition = sql`EXISTS (SELECT 1 FROM videos WHERE id = ${videoId} AND status = ${from} AND ${extra ?? sql`1 = 1`})`;
  const [, moved] = await db.batch([
    auditInsertIf(db, audit, precondition),
    db
      .update(videos)
      .set(set)
      .where(and(eq(videos.id, videoId), eq(videos.status, from), extra))
      .returning({ id: videos.id }),
  ]);
  return moved.length > 0;
}

// ---------------------------------------------------------------- reprocess

/**
 * failed -> processing, error cleared, and this attempt's workflow id stored in the same update.
 * Resolves false when the version was not failed (e.g. a double click).
 */
export async function beginReprocess(
  db: Db,
  videoId: string,
  versionId: string,
  workflowId: string,
  at: number,
  audit: AuditEntry,
): Promise<boolean> {
  const [version] = await db
    .select({ status: videoVersions.status })
    .from(videoVersions)
    .where(and(eq(videoVersions.id, versionId), eq(videoVersions.videoId, videoId)))
    .limit(1);
  if (!version) return false;
  const decision = decideVersion(version.status, 'reprocess', versionId);
  if (!decision.ok) return false;
  const precondition = sql`EXISTS (SELECT 1 FROM video_versions WHERE id = ${versionId}
    AND video_id = ${videoId} AND status = 'failed')`;
  const [, moved] = await db.batch([
    auditInsertIf(db, audit, precondition),
    db
      .update(videoVersions)
      .set({ status: decision.status, error: null, workflowId })
      .where(
        and(
          eq(videoVersions.id, versionId),
          eq(videoVersions.videoId, videoId),
          eq(videoVersions.status, 'failed'),
        ),
      )
      .returning({ id: videoVersions.id }),
  ]);
  return moved.length > 0;
}

// ---------------------------------------------------------------- delete

/**
 * Turns the video into a tombstone in one batch and removes everything that would still describe it: customers,
 * use cases, detections, analysis (transcript, on-screen text), search chunks, source-file rows, upload rows
 * and version rows. `share_items` stay, so a Screening shows the item as no longer available.
 * Object storage and the vector index are cleaned by the caller afterwards.
 */
export async function tombstone(
  db: Db,
  videoId: string,
  at: number,
  audit: AuditEntry,
): Promise<void> {
  await db.batch([
    db.delete(videoCustomers).where(eq(videoCustomers.videoId, videoId)),
    db.delete(videoUseCases).where(eq(videoUseCases.videoId, videoId)),
    db.delete(detections).where(eq(detections.videoId, videoId)),
    // Delete rows (never replace): the FTS triggers must see each removed chunk.
    db.delete(searchChunks).where(eq(searchChunks.videoId, videoId)),
    db
      .delete(videoAnalysis)
      .where(
        inArray(
          videoAnalysis.versionId,
          db
            .select({ id: videoVersions.id })
            .from(videoVersions)
            .where(eq(videoVersions.videoId, videoId)),
        ),
      ),
    db.delete(sourceFiles).where(eq(sourceFiles.videoId, videoId)),
    db.delete(uploads).where(eq(uploads.videoId, videoId)),
    db
      .update(videos)
      .set({
        title: 'Deleted video',
        description: null,
        status: 'deleted',
        section: null,
        serviceLineId: null,
        offerId: null,
        language: null,
        ownerUserId: null,
        currentVersionId: null,
        publishedVersionId: null,
        publishedAt: null,
        archivedAt: null,
        updatedAt: at,
      })
      .where(eq(videos.id, videoId)),
    db.delete(videoVersions).where(eq(videoVersions.videoId, videoId)),
    auditInsert(db, audit),
  ]);
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ---------------------------------------------------------------- customer added after processing

/**
 * A customer (or alias) was added: re-reads the stored transcript and OCR text of every published Anonymised video
 * and flags those that mention it. No AI runs. A published version is immutable and its detections are locked, so
 * nothing about the version changes; instead, per flagged video, in ONE batch and only while it is still published
 * and Anonymised: its live screenings are flagged and their creators and the admins notified (`share_flagged`, as
 * when a reviewer moves a video to Customers), the admins get a `video_names_customer` notification (the reviewer
 * then archives the video or uploads a corrected version), and an audit row is written. The video stays online until
 * an admin acts. Flagging the same video for the same customer twice does nothing. Resolves to the ids flagged.
 */
export async function flagAnonymisedMentions(
  db: Db,
  customer: Customer,
  at: number,
  audit: (videoId: string) => AuditEntry,
): Promise<string[]> {
  const flagged: string[] = [];
  // One read of every transcript and OCR chunk, then one read of flags for this customer.
  // `idx_notifications_names_customer` serves the json_extract lookup. The per-video batch
  // below still guards the write, so two callers cannot flag the same pair twice.
  const chunkRows = await db
    .select({
      videoId: videos.id,
      versionId: videos.publishedVersionId,
      kind: searchChunks.kind,
      startMs: searchChunks.startMs,
      text: searchChunks.text,
    })
    .from(videos)
    .leftJoin(
      searchChunks,
      and(
        eq(searchChunks.versionId, videos.publishedVersionId),
        inArray(searchChunks.kind, ['transcript', 'ocr']),
      ),
    )
    .where(
      and(
        eq(videos.status, 'published'),
        eq(videos.section, 'anonymised'),
        isNotNull(videos.publishedVersionId),
      ),
    );
  const byVideo = new Map<
    string,
    { versionId: string; chunks: { kind: string; startMs: number | null; text: string }[] }
  >();
  for (const row of chunkRows) {
    if (!row.versionId) continue;
    let entry = byVideo.get(row.videoId);
    if (!entry) {
      entry = { versionId: row.versionId, chunks: [] };
      byVideo.set(row.videoId, entry);
    }
    if (row.kind !== null && row.text !== null) {
      entry.chunks.push({ kind: row.kind, startMs: row.startMs, text: row.text });
    }
  }
  const existingFlags = await db
    .select({
      videoId: sql<string | null>`json_extract(${notifications.payload}, '$.videoId')`,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.kind, 'video_names_customer'),
        sql`json_extract(${notifications.payload}, '$.customerId') = ${customer.id}`,
      ),
    );
  const alreadyFlagged = new Set(
    existingFlags.flatMap((row) => (row.videoId == null ? [] : [row.videoId])),
  );

  for (const [videoId, { versionId, chunks }] of byVideo) {
    if (alreadyFlagged.has(videoId)) continue;
    const mention = findCustomerMention(customer, chunks);
    if (!mention) continue;

    const todo = sql`EXISTS (SELECT 1 FROM videos WHERE id = ${videoId} AND status = 'published'
        AND section = 'anonymised' AND published_version_id = ${versionId})
      AND NOT EXISTS (SELECT 1 FROM notifications WHERE kind = 'video_names_customer'
        AND json_extract(payload, '$.videoId') = ${videoId}
        AND json_extract(payload, '$.customerId') = ${customer.id})`;
    const liveShare = sql`s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ${at})
      AND s.id IN (SELECT share_id FROM share_items WHERE video_id = ${videoId})`;
    await db.batch([
      auditInsertIf(db, audit(videoId), todo),
      db.insert(notifications).select(
        sql`SELECT upper(hex(randomblob(13))), r.user_id, 'share_flagged',
            json_object('shareId', r.share_id, 'videoId', ${videoId}), ${at}, NULL
          FROM (
            SELECT s.created_by AS user_id, s.id AS share_id FROM shares s WHERE ${liveShare}
            UNION
            SELECT u.id, s.id FROM shares s CROSS JOIN users u
              WHERE u.role = 'admin' AND u.disabled_at IS NULL AND ${liveShare}
          ) r
          WHERE ${todo}
          AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = r.user_id AND n.kind = 'share_flagged'
            AND json_extract(n.payload, '$.shareId') = r.share_id AND json_extract(n.payload, '$.videoId') = ${videoId})`,
      ),
      db
        .update(shares)
        .set({ flaggedAt: at })
        .where(
          and(
            sql`${shares.revokedAt} IS NULL AND (${shares.expiresAt} IS NULL OR ${shares.expiresAt} > ${at})`,
            inArray(
              shares.id,
              db
                .select({ id: shareItems.shareId })
                .from(shareItems)
                .where(eq(shareItems.videoId, videoId)),
            ),
            todo,
          ),
        ),
      // Last: once an admin has a row, `todo` is false.
      db.insert(notifications).select(
        sql`SELECT upper(hex(randomblob(13))), u.id, 'video_names_customer',
            json_object('videoId', ${videoId}, 'customerId', ${customer.id}), ${at}, NULL
          FROM users u WHERE u.role = 'admin' AND u.disabled_at IS NULL AND ${todo}`,
      ),
    ]);
    flagged.push(videoId);
  }
  return flagged;
}
