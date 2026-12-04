import { sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { countedViewerSql } from './shares.js';

const TOP = 10;
const RECENT_FORWARDS = 10;
const SHARER_ID_CHARS = 8;

/**
 * A staff label for the analytics page. A blank name is not a name, and the account email is never used.
 */
function sharerLabel(name: string | null, userId: string): string {
  if (typeof name === 'string' && name.trim() !== '') return name;
  return `Unnamed member ${userId.slice(-SHARER_ID_CHARS)}`;
}

export interface AnalyticsPeriod {
  /** Epoch ms: the window's first moment (included). */
  since: number;
  /** Epoch ms: the window's last moment (included), and "now" for what is live. */
  now: number;
}

/**
 * Organisation-wide figures for a period. Opens, plays and watch time come from the event log (the only record
 * with times), so they follow the retention of view events and drop when a viewer is erased; viewers and forwards
 * count verified people, whose rows survive an erase. A viewer who denied or withdrew is left out by the
 * same `countedViewerSql` the screening total uses. No email address leaves this function: forwards carry the
 * viewer's domain only, and a sharer with no name is `Unnamed member` plus a short id.
 */
export async function globalAnalytics(db: Db, { since, now }: AnalyticsPeriod) {
  const [totals, events, topByPlays, topByShares, sharers, forwards] = await Promise.all([
    db.all<{
      publishedVideos: number;
      screeningsCreated: number;
      activeScreenings: number;
      viewers: number;
      forwards: number;
    }>(sql`
      SELECT
        (SELECT count(*) FROM videos WHERE status = 'published') AS publishedVideos,
        (SELECT count(*) FROM shares WHERE created_at BETWEEN ${since} AND ${now}) AS screeningsCreated,
        (SELECT count(*) FROM shares WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ${now})) AS activeScreenings,
        (SELECT count(*) FROM viewers WHERE first_verified_at BETWEEN ${since} AND ${now} AND ${countedViewerSql(sql`viewers.id`)}) AS viewers,
        (SELECT count(*) FROM viewers WHERE origin = 'forward' AND first_verified_at BETWEEN ${since} AND ${now} AND ${countedViewerSql(sql`viewers.id`)}) AS forwards`),
    db.all<{ opens: number; plays: number; watchedMs: number }>(sql`
      SELECT COALESCE(sum(type = 'open'), 0) AS opens, COALESCE(sum(type = 'play'), 0) AS plays,
             COALESCE(sum(watched_ms), 0) AS watchedMs
      FROM view_events WHERE created_at BETWEEN ${since} AND ${now}`),
    db.all<{ videoId: string; title: string; plays: number; watchedMs: number }>(sql`
      SELECT e.video_id AS videoId, v.title AS title, sum(e.type = 'play') AS plays, sum(e.watched_ms) AS watchedMs
      FROM view_events e JOIN videos v ON v.id = e.video_id
      WHERE e.created_at BETWEEN ${since} AND ${now}
      GROUP BY e.video_id HAVING plays > 0
      ORDER BY plays DESC, watchedMs DESC, e.video_id LIMIT ${TOP}`),
    db.all<{ videoId: string; title: string; shares: number }>(sql`
      SELECT i.video_id AS videoId, v.title AS title, count(DISTINCT s.id) AS shares
      FROM share_items i JOIN shares s ON s.id = i.share_id JOIN videos v ON v.id = i.video_id
      WHERE s.created_at BETWEEN ${since} AND ${now}
      GROUP BY i.video_id ORDER BY shares DESC, i.video_id LIMIT ${TOP}`),
    db.all<{ userId: string; name: string | null; screenings: number }>(sql`
      SELECT s.created_by AS userId, u.name AS name, count(*) AS screenings
      FROM shares s JOIN users u ON u.id = s.created_by
      WHERE s.created_at BETWEEN ${since} AND ${now}
      GROUP BY s.created_by ORDER BY screenings DESC, s.created_by LIMIT ${TOP}`),
    db.all<{
      viewerId: string;
      domain: string;
      shareId: string;
      shareTitle: string | null;
      at: number;
    }>(sql`
      SELECT w.id AS viewerId, w.domain AS domain, w.share_id AS shareId, s.title AS shareTitle,
             w.first_verified_at AS at
      FROM viewers w JOIN shares s ON s.id = w.share_id
      WHERE w.origin = 'forward' AND w.first_verified_at BETWEEN ${since} AND ${now}
        AND ${countedViewerSql(sql`w.id`)}
      ORDER BY w.first_verified_at DESC, w.id DESC LIMIT ${RECENT_FORWARDS}`),
  ]);
  const t = totals[0];
  const e = events[0];
  return {
    totals: {
      publishedVideos: Number(t?.publishedVideos ?? 0),
      screeningsCreated: Number(t?.screeningsCreated ?? 0),
      activeScreenings: Number(t?.activeScreenings ?? 0),
      viewers: Number(t?.viewers ?? 0),
      opens: Number(e?.opens ?? 0),
      plays: Number(e?.plays ?? 0),
      watchedMs: Number(e?.watchedMs ?? 0),
      forwards: Number(t?.forwards ?? 0),
    },
    topByPlays: topByPlays.map((r) => ({
      ...r,
      plays: Number(r.plays),
      watchedMs: Number(r.watchedMs),
    })),
    topByShares: topByShares.map((r) => ({ ...r, shares: Number(r.shares) })),
    topSharers: sharers.map((r) => ({
      userId: r.userId,
      name: sharerLabel(r.name, r.userId),
      screenings: Number(r.screenings),
    })),
    recentForwards: forwards,
  };
}

/**
 * Lifetime figures for one video: views (opens) and plays from the per-viewer totals, which outlive the event log,
 * and how many screenings include it. Counts only; no viewer is identified.
 */
export async function videoEngagement(db: Db, videoId: string) {
  const [row] = await db.all<{ views: number; plays: number; shares: number }>(sql`
    SELECT
      (SELECT COALESCE(sum(opens), 0) FROM view_stats WHERE video_id = ${videoId}) AS views,
      (SELECT COALESCE(sum(plays), 0) FROM view_stats WHERE video_id = ${videoId}) AS plays,
      (SELECT count(DISTINCT share_id) FROM share_items WHERE video_id = ${videoId}) AS shares`);
  return row ?? { views: 0, plays: 0, shares: 0 };
}
