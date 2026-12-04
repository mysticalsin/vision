import type { FactCompany } from '@vision/core';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { personalizedLandings, personalizedLandingVideos } from '../schema.js';

export type PersonalizedLandingStatus = 'draft' | 'published' | 'archived';
export type PersonalizedLandingRow = typeof personalizedLandings.$inferSelect;
export type PersonalizedLandingVideoRow = typeof personalizedLandingVideos.$inferSelect;

export interface PersonalizedLandingVideoInput {
  videoId: string;
  position: number;
  caption?: string | null;
  featured?: boolean;
}

export interface InsertPersonalizedLandingInput {
  id: string;
  slug: string;
  customer: FactCompany;
  recipientCompany?: string;
  title: string;
  status?: PersonalizedLandingStatus;
  archetype?: string;
  anonymized?: boolean;
  specJson: Record<string, unknown>;
  packJson: Record<string, unknown>;
  qualityJson: Record<string, unknown>;
  sourcesJson?: unknown[];
  engine?: string;
  createdBy: string;
  createdAt: number;
  updatedAt?: number;
  publishedAt?: number | null;
  videos?: readonly PersonalizedLandingVideoInput[];
}

export interface UpdatePersonalizedLandingPatch {
  title?: string;
  recipientCompany?: string;
  archetype?: string;
  anonymized?: boolean;
  specJson?: Record<string, unknown>;
  packJson?: Record<string, unknown>;
  qualityJson?: Record<string, unknown>;
  sourcesJson?: unknown[];
  engine?: string;
  updatedAt: number;
  videos?: readonly PersonalizedLandingVideoInput[];
}

export interface ListPersonalizedLandingsOptions {
  customer?: FactCompany;
  status?: PersonalizedLandingStatus;
  limit?: number;
}

/** D1 allows 100 bound parameters per statement; a video attachment row binds 5. */
const VIDEOS_PER_INSERT = 15;

function buildVideoInserts(
  db: Db,
  landingId: string,
  videos: readonly PersonalizedLandingVideoInput[],
) {
  const rows = videos.map((video) => ({
    landingId,
    videoId: video.videoId,
    position: video.position,
    caption: video.caption ?? null,
    featured: video.featured ?? false,
  }));
  const statements = [];
  for (let i = 0; i < rows.length; i += VIDEOS_PER_INSERT) {
    statements.push(
      db.insert(personalizedLandingVideos).values(rows.slice(i, i + VIDEOS_PER_INSERT)),
    );
  }
  return statements;
}

/** Inserts a personalized landing page and its optional attached videos atomically. */
export async function insertLanding(
  db: Db,
  input: InsertPersonalizedLandingInput,
): Promise<PersonalizedLandingRow> {
  const status: PersonalizedLandingStatus = input.status ?? 'draft';
  const updatedAt = input.updatedAt ?? input.createdAt;
  const publishedAt =
    input.publishedAt !== undefined ? input.publishedAt : status === 'published' ? updatedAt : null;

  const landingValues: typeof personalizedLandings.$inferInsert = {
    id: input.id,
    slug: input.slug,
    customer: input.customer,
    recipientCompany: input.recipientCompany ?? '',
    title: input.title,
    status,
    archetype: input.archetype ?? 'cinematic-screening',
    anonymized: input.anonymized ?? false,
    specJson: input.specJson,
    packJson: input.packJson,
    qualityJson: input.qualityJson,
    sourcesJson: input.sourcesJson ?? [],
    engine: input.engine ?? 'deterministic',
    createdBy: input.createdBy,
    createdAt: input.createdAt,
    updatedAt,
    publishedAt,
  };

  const videoInserts = buildVideoInserts(db, input.id, input.videos ?? []);
  if (videoInserts.length === 0) {
    const [row] = await db.insert(personalizedLandings).values(landingValues).returning();
    if (!row) throw new Error(`personalized_landings: row ${input.id} missing after insert`);
    return row;
  }

  await db.batch([db.insert(personalizedLandings).values(landingValues), ...videoInserts]);
  const created = await findById(db, input.id);
  if (!created) throw new Error(`personalized_landings: row ${input.id} missing after insert`);
  return created;
}

/**
 * Updates mutable fields on a landing page. When `patch.videos` is provided,
 * atomically replaces all rows in `personalized_landing_videos` for this landing.
 */
export async function updateLanding(
  db: Db,
  id: string,
  patch: UpdatePersonalizedLandingPatch,
): Promise<PersonalizedLandingRow | null> {
  const setValues: Partial<typeof personalizedLandings.$inferInsert> = {
    updatedAt: patch.updatedAt,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.recipientCompany !== undefined ? { recipientCompany: patch.recipientCompany } : {}),
    ...(patch.archetype !== undefined ? { archetype: patch.archetype } : {}),
    ...(patch.anonymized !== undefined ? { anonymized: patch.anonymized } : {}),
    ...(patch.specJson !== undefined ? { specJson: patch.specJson } : {}),
    ...(patch.packJson !== undefined ? { packJson: patch.packJson } : {}),
    ...(patch.qualityJson !== undefined ? { qualityJson: patch.qualityJson } : {}),
    ...(patch.sourcesJson !== undefined ? { sourcesJson: patch.sourcesJson } : {}),
    ...(patch.engine !== undefined ? { engine: patch.engine } : {}),
  };

  if (patch.videos === undefined) {
    const [updated] = await db
      .update(personalizedLandings)
      .set(setValues)
      .where(eq(personalizedLandings.id, id))
      .returning();
    return updated ?? null;
  }

  const existing = await findById(db, id);
  if (!existing) return null;

  await db.batch([
    db.update(personalizedLandings).set(setValues).where(eq(personalizedLandings.id, id)),
    db.delete(personalizedLandingVideos).where(eq(personalizedLandingVideos.landingId, id)),
    ...buildVideoInserts(db, id, patch.videos),
  ]);
  return findById(db, id);
}

/**
 * Transitions a landing page status:
 * - `'published'` sets `publishedAt = at`
 * - `'archived'` preserves the existing `publishedAt`
 * - `'draft'` clears `publishedAt = null`
 */
export async function setStatus(
  db: Db,
  id: string,
  status: PersonalizedLandingStatus,
  at: number,
): Promise<PersonalizedLandingRow | null> {
  const patch: Partial<typeof personalizedLandings.$inferInsert> = {
    status,
    updatedAt: at,
    ...(status === 'published' ? { publishedAt: at } : {}),
    ...(status === 'draft' ? { publishedAt: null } : {}),
  };
  const [row] = await db
    .update(personalizedLandings)
    .set(patch)
    .where(eq(personalizedLandings.id, id))
    .returning();
  return row ?? null;
}

export async function findById(db: Db, id: string): Promise<PersonalizedLandingRow | null> {
  const [row] = await db
    .select()
    .from(personalizedLandings)
    .where(eq(personalizedLandings.id, id))
    .limit(1);
  return row ?? null;
}

export async function findBySlug(db: Db, slug: string): Promise<PersonalizedLandingRow | null> {
  const [row] = await db
    .select()
    .from(personalizedLandings)
    .where(eq(personalizedLandings.slug, slug))
    .limit(1);
  return row ?? null;
}

export async function findPublishedBySlug(
  db: Db,
  slug: string,
): Promise<PersonalizedLandingRow | null> {
  const [row] = await db
    .select()
    .from(personalizedLandings)
    .where(and(eq(personalizedLandings.status, 'published'), eq(personalizedLandings.slug, slug)))
    .limit(1);
  return row ?? null;
}

export async function listLandings(
  db: Db,
  options: ListPersonalizedLandingsOptions = {},
): Promise<PersonalizedLandingRow[]> {
  const conditions = [];
  if (options.customer !== undefined) {
    conditions.push(eq(personalizedLandings.customer, options.customer));
  }
  if (options.status !== undefined) {
    conditions.push(eq(personalizedLandings.status, options.status));
  }
  const query = db
    .select()
    .from(personalizedLandings)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(personalizedLandings.updatedAt), desc(personalizedLandings.id));
  if (options.limit !== undefined) {
    return query.limit(options.limit);
  }
  return query;
}

/** D1 allows 100 bound parameters per statement: id-list reads stay well below that. */
const IN_SLICE = 50;

export async function listVideosForLanding(
  db: Db,
  landingId: string,
): Promise<PersonalizedLandingVideoRow[]> {
  return db
    .select()
    .from(personalizedLandingVideos)
    .where(eq(personalizedLandingVideos.landingId, landingId))
    .orderBy(asc(personalizedLandingVideos.position), asc(personalizedLandingVideos.videoId));
}

/** Batched attached-video counts per landing id (uses the covering primary key). */
export async function videoCountsForLandings(
  db: Db,
  landingIds: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const unique = [...new Set(landingIds)];
  for (let i = 0; i < unique.length; i += IN_SLICE) {
    const part = unique.slice(i, i + IN_SLICE);
    const rows = await db
      .select({ landingId: personalizedLandingVideos.landingId, n: sql<number>`count(*)` })
      .from(personalizedLandingVideos)
      .where(inArray(personalizedLandingVideos.landingId, part))
      .groupBy(personalizedLandingVideos.landingId);
    for (const row of rows) counts.set(row.landingId, Number(row.n ?? 0));
  }
  return counts;
}

/**
 * Hot-path playback gate: returns true only when `landingId` is published
 * and `videoId` is attached to it. Single JOIN query hitting composite PK + PK.
 */
export async function isVideoPlayableOnPublishedLanding(
  db: Db,
  landingId: string,
  videoId: string,
): Promise<boolean> {
  const rows = await db
    .select({ landingId: personalizedLandingVideos.landingId })
    .from(personalizedLandingVideos)
    .innerJoin(
      personalizedLandings,
      eq(personalizedLandings.id, personalizedLandingVideos.landingId),
    )
    .where(
      and(
        eq(personalizedLandingVideos.landingId, landingId),
        eq(personalizedLandingVideos.videoId, videoId),
        eq(personalizedLandings.status, 'published'),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Deletes a personalized landing page (cascades attached video links). Returns true if deleted. */
export async function deleteLanding(db: Db, id: string): Promise<boolean> {
  const deleted = await db
    .delete(personalizedLandings)
    .where(eq(personalizedLandings.id, id))
    .returning({ id: personalizedLandings.id });
  return deleted.length > 0;
}
