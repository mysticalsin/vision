import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../client.js';
import { videoVersions } from '../schema.js';
import { decideVersion } from '../version-transition.js';

export type VideoVersion = typeof videoVersions.$inferSelect;

export async function findById(db: Db, id: string): Promise<VideoVersion | null> {
  const [row] = await db.select().from(videoVersions).where(eq(videoVersions.id, id)).limit(1);
  return row ?? null;
}

/** Stores the workflow id once, and only while the version is still processing. */
export async function setWorkflowId(db: Db, id: string, workflowId: string): Promise<void> {
  await db
    .update(videoVersions)
    .set({ workflowId })
    .where(
      and(
        eq(videoVersions.id, id),
        eq(videoVersions.status, 'processing'),
        isNull(videoVersions.workflowId),
      ),
    );
}

/** Fails a version that is still processing. When `workflowId` is set, only that run is failed. */
export async function markFailed(
  db: Db,
  id: string,
  error: string,
  workflowId?: string,
): Promise<void> {
  const row = await findById(db, id);
  if (!row) return;
  const decision = decideVersion(row.status, 'fail', id);
  if (!decision.ok) return;
  await db
    .update(videoVersions)
    .set({ status: decision.status, error })
    .where(
      and(
        eq(videoVersions.id, id),
        eq(videoVersions.status, row.status),
        workflowId === undefined ? undefined : eq(videoVersions.workflowId, workflowId),
      ),
    );
}
