import { eq } from 'drizzle-orm';
import type { Db } from '../client.js';
import { uploadAborts } from '../schema.js';

export interface NewUploadAbort {
  id: string;
  key: string;
  r2UploadId: string;
  createdAt: number;
}

/** One row per storage upload. A second failure for the same upload leaves the first row. */
export async function remember(db: Db, row: NewUploadAbort): Promise<void> {
  await db
    .insert(uploadAborts)
    .values(row)
    .onConflictDoNothing({ target: uploadAborts.r2UploadId });
}

export async function list(db: Db, limit: number) {
  return db
    .select({
      id: uploadAborts.id,
      key: uploadAborts.key,
      r2UploadId: uploadAborts.r2UploadId,
    })
    .from(uploadAborts)
    .orderBy(uploadAborts.createdAt)
    .limit(limit);
}

export async function forget(db: Db, id: string): Promise<void> {
  await db.delete(uploadAborts).where(eq(uploadAborts.id, id));
}
