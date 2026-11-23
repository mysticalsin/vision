import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  UPLOAD_ABORT_LEASE_MS,
  UPLOAD_ABORT_MAX_AGE_MS,
  UPLOAD_ABORT_MAX_ATTEMPTS,
  keyHoldsAddress,
  safeFilename,
  type CappedUploadAbort,
  type LeasedUploadAbort,
  type PendingUploadAbort,
} from '@vision/core';
import type { Db } from '../client.js';
import { uploadAborts } from '../schema.js';

/** One statement stays within D1's 100 bound parameters (5 columns). Attempts and the lease use their defaults. */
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

export interface SubjectAbort {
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

/**
 * Pending aborts an erase of `email` must remove: the uploader owns the row, or the object key's
 * filename is the safe form of that address. Staff erase never reaches this through the portal.
 */
export async function listForSubject(db: Db, email: string): Promise<SubjectAbort[]> {
  const token = safeFilename(email).toLowerCase();
  const needle = token === '' || token === 'file' ? '' : token;
  const rows = await db.all<{ id: string; key: string; r2UploadId: string; owned: number }>(sql`
    SELECT id, key, r2_upload_id AS r2UploadId,
           CASE WHEN owner_id IN (SELECT id FROM users WHERE email = ${email}) THEN 1 ELSE 0 END AS owned
    FROM upload_aborts
    WHERE owner_id IN (SELECT id FROM users WHERE email = ${email})
       OR (${needle} != '' AND instr(lower(key), ${needle}) > 0)
  `);
  return rows
    .filter((row) => row.owned === 1 || keyHoldsAddress(row.key, email))
    .map(({ id, key, r2UploadId }) => ({ id, key, r2UploadId }));
}

/** Deletes the listed rows. A live lease does not keep a subject's filename. */
export async function forgetIds(db: Db, ids: readonly string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += REMEMBER_CHUNK) {
    const chunk = ids.slice(i, i + REMEMBER_CHUNK);
    if (chunk.length === 0) continue;
    await db.delete(uploadAborts).where(inArray(uploadAborts.id, [...chunk]));
  }
}

/** Deletes every pending abort whose key sits under `prefix`. `%`, `_`, and `\` in the prefix are literal. */
export async function forgetByPrefix(db: Db, prefix: string): Promise<void> {
  const escaped = prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`);
  await db.delete(uploadAborts).where(sql`${uploadAborts.key} LIKE ${`${escaped}%`} ESCAPE '\\'`);
}
