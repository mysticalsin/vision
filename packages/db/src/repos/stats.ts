import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../client.js';
import { viewStats } from '../schema.js';

export type ViewStat = typeof viewStats.$inferSelect;

export interface ViewStatKey {
  shareId: string;
  viewerId: string;
  videoId: string;
}

/** What one event adds to the aggregate. Omitted counters add zero. */
export interface ViewStatDelta {
  opens?: number;
  plays?: number;
  watchedMs?: number;
  /** Playback position seen in this event; only raises `max_position_ms`. */
  positionMs?: number;
  /** Once true stays true. */
  completed?: boolean;
  /** Event time, epoch ms; only moves `last_at` forward. */
  at: number;
}

/**
 * The atomic upsert of the (share, viewer, video) aggregate as a single statement (for a `db.batch`, or awaited
 * through `upsertViewStat`), so concurrent heartbeats cannot lose updates: counters add, `max_position_ms` and
 * `last_at` take the maximum, `completed` latches.
 */
export function viewStatUpsert(db: Db, key: ViewStatKey, delta: ViewStatDelta, when: SQL) {
  const opens = delta.opens ?? 0;
  const plays = delta.plays ?? 0;
  const watchedMs = delta.watchedMs ?? 0;
  const maxPositionMs = delta.positionMs ?? 0;
  const completed = delta.completed ?? false;
  // No selected row means no insert and no conflict update. `when` is required so a caller cannot skip it.
  return db
    .insert(viewStats)
    .select(
      sql`select ${key.shareId}, ${key.viewerId}, ${key.videoId}, ${opens}, ${plays}, ${watchedMs}, ${maxPositionMs}, ${completed ? 1 : 0}, ${delta.at} where ${when}`,
    )
    .onConflictDoUpdate({
      target: [viewStats.shareId, viewStats.viewerId, viewStats.videoId],
      set: {
        opens: sql`${viewStats.opens} + excluded.opens`,
        plays: sql`${viewStats.plays} + excluded.plays`,
        watchedMs: sql`${viewStats.watchedMs} + excluded.watched_ms`,
        maxPositionMs: sql`max(${viewStats.maxPositionMs}, excluded.max_position_ms)`,
        completed: sql`max(${viewStats.completed}, excluded.completed)`,
        lastAt: sql`max(${viewStats.lastAt}, excluded.last_at)`,
      },
    });
}

export async function upsertViewStat(
  db: Db,
  key: ViewStatKey,
  delta: ViewStatDelta,
  when: SQL,
): Promise<void> {
  await viewStatUpsert(db, key, delta, when);
}

export async function get(db: Db, key: ViewStatKey): Promise<ViewStat | null> {
  const [row] = await db
    .select()
    .from(viewStats)
    .where(
      and(
        eq(viewStats.shareId, key.shareId),
        eq(viewStats.viewerId, key.viewerId),
        eq(viewStats.videoId, key.videoId),
      ),
    )
    .limit(1);
  return row ?? null;
}
