import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { uploads } from '../schema.js';
import type { UploadKind, UploadPart } from '../types.js';

export type Upload = typeof uploads.$inferSelect;

/** How long a completion may hold the upload before another caller can take it. */
export const UPLOAD_CLAIM_LEASE_MS = 15 * 60 * 1000;

export interface NewUpload {
  id: string;
  kind: UploadKind;
  key: string;
  r2UploadId: string;
  /** Existing video for a replacement or a source file; null when the upload will create the video. */
  videoId: string | null;
  filename: string;
  size: number;
  contentType: string;
  partSize: number;
  createdBy: string;
  createdAt: number;
  /** True only for the upload that creates a synthetic story. */
  synthetic?: boolean;
}

export async function create(db: Db, input: NewUpload): Promise<void> {
  await db.insert(uploads).values({
    ...input,
    synthetic: input.synthetic === true,
    parts: [],
    completedAt: null,
  });
}

export async function findById(db: Db, id: string): Promise<Upload | null> {
  const [row] = await db.select().from(uploads).where(eq(uploads.id, id)).limit(1);
  return row ?? null;
}

/** Unfinished, and either unclaimed or held by a claim that has reached its lease. */
function openOrExpiredClaim(at: number) {
  return and(
    isNull(uploads.completedAt),
    or(isNull(uploads.claimedAt), lte(uploads.claimedAt, at - UPLOAD_CLAIM_LEASE_MS)),
  );
}

/**
 * Records (or replaces) one uploaded part. A single UPDATE rewrites the JSON list, so parts
 * arriving in parallel never overwrite each other. False when the upload is gone, finished,
 * or held by a claim that has not reached its lease.
 */
export async function recordPart(
  db: Db,
  id: string,
  part: UploadPart,
  now: number,
): Promise<boolean> {
  const rows = await db
    .update(uploads)
    .set({
      parts: sql`(
        SELECT json_group_array(json(value)) FROM (
          SELECT value FROM json_each(COALESCE(${uploads.parts}, '[]'))
            WHERE json_extract(value, '$.partNumber') <> ${part.partNumber}
          UNION ALL SELECT ${JSON.stringify(part)}
        )
      )`,
    })
    .where(and(eq(uploads.id, id), openOrExpiredClaim(now)))
    .returning({ id: uploads.id });
  return rows.length > 0;
}

/**
 * Takes the right to complete an upload without marking it done. One caller wins.
 * A claim older than the lease can be taken again.
 */
export async function claimCompletion(db: Db, id: string, at: number): Promise<boolean> {
  const rows = await db
    .update(uploads)
    .set({ claimedAt: at })
    .where(and(eq(uploads.id, id), openOrExpiredClaim(at)))
    .returning({ id: uploads.id });
  return rows.length > 0;
}

/** Marks the upload done only while this caller's claim is still the one on the row. */
export async function finishCompletion(
  db: Db,
  id: string,
  claimedAt: number,
  at: number,
): Promise<boolean> {
  const rows = await db
    .update(uploads)
    .set({ completedAt: at })
    .where(and(eq(uploads.id, id), eq(uploads.claimedAt, claimedAt), isNull(uploads.completedAt)))
    .returning({ id: uploads.id });
  return rows.length > 0;
}

/** Gives this caller's unfinished claim back. A newer claim and a finished upload stay. */
export async function releaseCompletion(db: Db, id: string, claimedAt: number): Promise<boolean> {
  const rows = await db
    .update(uploads)
    .set({ claimedAt: null })
    .where(and(eq(uploads.id, id), eq(uploads.claimedAt, claimedAt), isNull(uploads.completedAt)))
    .returning({ id: uploads.id });
  return rows.length > 0;
}

/** Removes an upload that has not completed and is not held by a live claim. */
export async function deleteIncomplete(db: Db, id: string, now: number): Promise<boolean> {
  const rows = await db
    .delete(uploads)
    .where(and(eq(uploads.id, id), openOrExpiredClaim(now)))
    .returning({ id: uploads.id });
  return rows.length > 0;
}
