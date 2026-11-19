import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  UPLOAD_ABORT_LEASE_MS,
  UPLOAD_ABORT_MAX_AGE_MS,
  UPLOAD_ABORT_MAX_ATTEMPTS,
  type CappedUploadAbort,
  type LeasedUploadAbort,
  type PendingUploadAbort,
} from '@vision/core';
import type { Db } from '../client.js';
import { uploadAborts } from '../schema.js';

/** One statement stays within D1's 100 bound parameters. */
const REMEMBER_CHUNK = 20;

interface StoredAbort {
  id: string;
  key: string;
  r2_upload_id: string;
  attempts: number;
  created_at: number;
  claimed_at?: number | null;
}

function capped(row: StoredAbort): CappedUploadAbort {
  return {
    id: row.id,
    key: row.key,
    r2UploadId: row.r2_upload_id,
    attempts: row.attempts,
    createdAt: row.created_at,
  };
}

/** One row per storage upload. A second failure for the same upload leaves the first row. */
export async function remember(db: Db, row: PendingUploadAbort): Promise<void> {
  await rememberMany(db, [row]);
}

export async function rememberMany(db: Db, rows: readonly PendingUploadAbort[]): Promise<void> {
  for (let i = 0; i < rows.length; i += REMEMBER_CHUNK) {
    const chunk = rows.slice(i, i + REMEMBER_CHUNK);
    if (chunk.length === 0) continue;
    await db
      .insert(uploadAborts)
      .values(
        chunk.map((row) => ({
          id: row.id,
          key: row.key,
          r2UploadId: row.r2UploadId,
          createdAt: row.createdAt,
          ownerId: row.ownerId,
        })),
      )
      .onConflictDoNothing({ target: uploadAborts.r2UploadId });
  }
}

/** Rows already past 8 attempts or 7 days, and not held by a live lease. */
export async function dropCapped(db: Db, now: number, limit: number): Promise<CappedUploadAbort[]> {
  const rows = await db.all<StoredAbort>(sql`
    DELETE FROM upload_aborts WHERE rowid IN (
      SELECT rowid FROM upload_aborts
      WHERE (claimed_at IS NULL OR claimed_at <= ${now - UPLOAD_ABORT_LEASE_MS})
        AND (attempts >= ${UPLOAD_ABORT_MAX_ATTEMPTS} OR created_at <= ${now - UPLOAD_ABORT_MAX_AGE_MS})
      LIMIT ${limit}
    ) RETURNING id, key, r2_upload_id, attempts, created_at
  `);
  return rows.map(capped);
}

/** Claims the oldest eligible rows and counts one attempt on each. A live lease is not claimed again. */
export async function lease(db: Db, limit: number, now: number): Promise<LeasedUploadAbort[]> {
  const rows = await db.all<StoredAbort>(sql`
    UPDATE upload_aborts
    SET claimed_at = ${now}, attempts = attempts + 1
    WHERE rowid IN (
      SELECT rowid FROM upload_aborts
      WHERE (claimed_at IS NULL OR claimed_at <= ${now - UPLOAD_ABORT_LEASE_MS})
        AND attempts < ${UPLOAD_ABORT_MAX_ATTEMPTS}
        AND created_at > ${now - UPLOAD_ABORT_MAX_AGE_MS}
      ORDER BY created_at
      LIMIT ${limit}
    ) RETURNING id, key, r2_upload_id, attempts, created_at, claimed_at
  `);
  return rows.map((row) => ({ ...capped(row), claimedAt: row.claimed_at ?? now }));
}

async function deleteLeased(db: Db, ids: readonly string[], claimedAt: number): Promise<void> {
  if (ids.length === 0) return;
  await db
    .delete(uploadAborts)
    .where(and(inArray(uploadAborts.id, [...ids]), eq(uploadAborts.claimedAt, claimedAt)));
}

export const forgetLeased = deleteLeased;
export const dropLeased = deleteLeased;

export async function releaseLeased(
  db: Db,
  ids: readonly string[],
  claimedAt: number,
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(uploadAborts)
    .set({ claimedAt: null })
    .where(and(inArray(uploadAborts.id, [...ids]), eq(uploadAborts.claimedAt, claimedAt)));
}

export interface OwnedAbort {
  id: string;
  key: string;
  r2UploadId: string;
}

/** Pending aborts stored for this uploading user. */
export async function listByOwner(db: Db, ownerId: string): Promise<OwnedAbort[]> {
  const rows = await db
    .select({ id: uploadAborts.id, key: uploadAborts.key, r2UploadId: uploadAborts.r2UploadId })
    .from(uploadAborts)
    .where(eq(uploadAborts.ownerId, ownerId));
  return rows;
}

/** Deletes every pending abort for that user, including one a retention run has leased. */
export async function forgetByOwner(db: Db, ownerId: string): Promise<void> {
  await db.delete(uploadAborts).where(eq(uploadAborts.ownerId, ownerId));
}
