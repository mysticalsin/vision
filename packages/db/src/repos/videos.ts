import { and, desc, eq, exists, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../client.js';
import { auditInsert, type AuditEntry } from './audit.js';
import { videoCustomers, videos, videoUseCases, videoVersions } from '../schema.js';
import type { VideoSection } from '../types.js';

export type Video = typeof videos.$inferSelect;

/**
 * Who is asking, so a list can never be accidentally unscoped:
 * - `library`: the whole published library (any signed-in staff member).
 * - `videos`: only these ids (e.g. the items of one Screening).
 */
export type VideoScope = { kind: 'library' } | { kind: 'videos'; videoIds: readonly string[] };

export interface LibraryFilter {
  scope: VideoScope;
  section?: VideoSection;
  serviceLineId?: string;
  offerId?: string;
  useCaseId?: string;
  customerId?: string;
  language?: string;
  ownerUserId?: string;
  /** Page size; defaults to 24, capped at 100. */
  limit?: number;
}

/** Position after the last row of the previous page (newest first, ties broken by id). */
export interface VideoCursor {
  publishedAt: number;
  id: string;
}

export interface VideoPage {
  items: Video[];
  nextCursor: VideoCursor | null;
}

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 100;

export async function findById(db: Db, id: string): Promise<Video | null> {
  const [row] = await db.select().from(videos).where(eq(videos.id, id)).limit(1);
  return row ?? null;
}

/**
 * Published videos only, newest first. `status = 'published'` is fixed here, not a filter option:
 * processing, needs_review, archived and deleted (tombstone) videos are never returned.
 * Assumes published rows carry `published_at`.
 */
export async function listPublished(
  db: Db,
  filter: LibraryFilter,
  cursor?: VideoCursor,
): Promise<VideoPage> {
  const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);

  const conditions: (SQL | undefined)[] = [eq(videos.status, 'published')];
  if (filter.scope.kind === 'videos') {
    // inArray with an empty list is a SQL error in some dialects; an empty scope matches nothing.
    if (filter.scope.videoIds.length === 0) return { items: [], nextCursor: null };
    conditions.push(inArray(videos.id, [...filter.scope.videoIds]));
  }
  if (filter.section) conditions.push(eq(videos.section, filter.section));
  if (filter.serviceLineId) conditions.push(eq(videos.serviceLineId, filter.serviceLineId));
  if (filter.offerId) conditions.push(eq(videos.offerId, filter.offerId));
  if (filter.language) conditions.push(eq(videos.language, filter.language));
  if (filter.ownerUserId) conditions.push(eq(videos.ownerUserId, filter.ownerUserId));
  if (filter.customerId) {
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(videoCustomers)
          .where(
            and(
              eq(videoCustomers.videoId, videos.id),
              eq(videoCustomers.customerId, filter.customerId),
            ),
          ),
      ),
    );
  }
  if (filter.useCaseId) {
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(videoUseCases)
          .where(
            and(eq(videoUseCases.videoId, videos.id), eq(videoUseCases.termId, filter.useCaseId)),
          ),
      ),
    );
  }
  if (cursor) {
    conditions.push(
      or(
        lt(videos.publishedAt, cursor.publishedAt),
        and(eq(videos.publishedAt, cursor.publishedAt), lt(videos.id, cursor.id)),
      ),
    );
  }

  const rows = await db
    .select()
    .from(videos)
    .where(and(...conditions))
    .orderBy(desc(videos.publishedAt), desc(videos.id))
    .limit(limit + 1);

  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  const nextCursor =
    rows.length > limit && last?.publishedAt != null
      ? { publishedAt: last.publishedAt, id: last.id }
      : null;
  return { items, nextCursor };
}

/** What a version records about the uploaded final cut. */
export interface NewVersionSource {
  videoId: string;
  versionId: string;
  sourceKey: string;
  sourceSize: number;
  sourceName: string;
  createdBy: string;
  at: number;
  /** Chosen before `workflow.start` and stored in this same insert. */
  workflowId?: string;
  /** Written in the same atomic batch as the version, so there is never a version without its record. */
  audit?: AuditEntry;
}

export interface NewVideoWithVersion extends NewVersionSource {
  title: string;
  /** Origin flag. Absent stays not synthetic. A later version does not carry this. */
  synthetic?: boolean;
}

/**
 * Creates a video (status `processing`, owned by the uploader) with its first version, in one
 * atomic batch. D1 has no interactive transactions, so the three writes travel together.
 */
export async function createWithFirstVersion(db: Db, input: NewVideoWithVersion): Promise<void> {
  await db.batch([
    db.insert(videos).values({
      id: input.videoId,
      title: input.title,
      status: 'processing',
      ownerUserId: input.createdBy,
      createdAt: input.at,
      updatedAt: input.at,
      createdBy: input.createdBy,
      synthetic: input.synthetic === true,
    }),
    db.insert(videoVersions).values({
      id: input.versionId,
      videoId: input.videoId,
      number: 1,
      status: 'processing',
      sourceKey: input.sourceKey,
      sourceSize: input.sourceSize,
      sourceName: input.sourceName,
      workflowId: input.workflowId,
      createdAt: input.at,
      createdBy: input.createdBy,
    }),
    db
      .update(videos)
      .set({ currentVersionId: input.versionId })
      .where(eq(videos.id, input.videoId)),
    ...(input.audit ? [auditInsert(db, input.audit)] : []),
  ]);
}

/**
 * Adds the next version (max + 1, computed inside the INSERT) to an existing video and makes it
 * the current one. Status and the published version are left alone: a published video keeps
 * playing its old version until an admin publishes the new one. Resolves to the new number.
 */
export async function addVersion(db: Db, input: NewVersionSource): Promise<number> {
  await db.batch([
    db.insert(videoVersions).values({
      id: input.versionId,
      videoId: input.videoId,
      number: sql`(SELECT COALESCE(MAX(${videoVersions.number}), 0) + 1 FROM ${videoVersions} WHERE ${videoVersions.videoId} = ${input.videoId})`,
      status: 'processing',
      sourceKey: input.sourceKey,
      sourceSize: input.sourceSize,
      sourceName: input.sourceName,
      workflowId: input.workflowId,
      createdAt: input.at,
      createdBy: input.createdBy,
    }),
    db
      .update(videos)
      .set({ currentVersionId: input.versionId, updatedAt: input.at })
      .where(eq(videos.id, input.videoId)),
    ...(input.audit ? [auditInsert(db, input.audit)] : []),
  ]);
  const [row] = await db
    .select({ number: videoVersions.number })
    .from(videoVersions)
    .where(eq(videoVersions.id, input.versionId))
    .limit(1);
  if (!row) throw new Error(`video_versions: row ${input.versionId} missing after insert`);
  return row.number;
}
