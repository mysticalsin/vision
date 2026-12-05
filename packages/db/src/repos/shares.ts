import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { CONSENT_POLICY_VERSION, newId } from '@vision/core';
import type { Db } from '../client.js';
import {
  customers,
  shareItems,
  shareRecipients,
  shares,
  users,
  videoCustomers,
  videos,
  videoVersions,
  viewEvents,
  viewers,
  viewStats,
} from '../schema.js';
import { auditInsert, auditInsertIf, type AuditEntry } from './audit.js';

export type Share = typeof shares.$inferSelect;

export interface NewShare {
  /** SHA-256 of the share token; the token itself is never stored. */
  tokenHash: string;
  /** The token sealed for later retrieval; omitted when there is none. */
  tokenEnc?: string | null;
  createdBy: string;
  title?: string | null;
  message?: string | null;
  /** Epoch ms; null = never expires. */
  expiresAt: number | null;
  watermark?: boolean;
  namedAckAt?: number | null;
  /** Exact viewer domains; null or omitted = no lock. */
  domainLock?: string[] | null;
  /** `email` (default) or `public`. Omitted rows stay email-gated. */
  accessMode?: 'email' | 'public';
  createdAt: number;
}

export async function create(db: Db, input: NewShare): Promise<Share> {
  const row: typeof shares.$inferInsert = {
    id: newId(input.createdAt),
    tokenHash: input.tokenHash,
    createdBy: input.createdBy,
    title: input.title ?? null,
    message: input.message ?? null,
    expiresAt: input.expiresAt,
    namedAckAt: input.namedAckAt ?? null,
    domainLock: input.domainLock ?? null,
    accessMode: input.accessMode ?? 'email',
    createdAt: input.createdAt,
    ...(input.watermark === undefined ? {} : { watermark: input.watermark }),
  };
  await db.insert(shares).values(row);
  const created = await findById(db, row.id);
  if (!created) throw new Error(`shares: row ${row.id} missing after insert`);
  return created;
}

export async function findById(db: Db, id: string): Promise<Share | null> {
  const [row] = await db.select().from(shares).where(eq(shares.id, id)).limit(1);
  return row ?? null;
}

/** Returns the share regardless of expiry/revocation; the caller decides how to present those states. */
export async function findByTokenHash(db: Db, tokenHash: string): Promise<Share | null> {
  const [row] = await db.select().from(shares).where(eq(shares.tokenHash, tokenHash)).limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------- creating

/** D1 allows 100 bound parameters per statement; a recipient row binds 3. */
const RECIPIENTS_PER_INSERT = 30;

export interface NewScreening extends NewShare {
  title: string;
  /** Distinct, in display order. */
  videoIds: readonly string[];
  /** Distinct, normalised. */
  recipients: readonly string[];
  /** Written in the same atomic batch as the share. */
  audits: readonly AuditEntry[];
}

/** The share, its items, its recipients and its audit rows in one atomic batch. Resolves to the share id. */
export async function createScreening(db: Db, input: NewScreening): Promise<string> {
  const id = newId(input.createdAt);
  const recipientRows = input.recipients.map((email) => ({
    shareId: id,
    email,
    invitedAt: input.createdAt,
  }));
  const recipientInserts = [];
  for (let i = 0; i < recipientRows.length; i += RECIPIENTS_PER_INSERT) {
    recipientInserts.push(
      db.insert(shareRecipients).values(recipientRows.slice(i, i + RECIPIENTS_PER_INSERT)),
    );
  }
  await db.batch([
    db.insert(shares).values({
      id,
      tokenHash: input.tokenHash,
      tokenEnc: input.tokenEnc ?? null,
      createdBy: input.createdBy,
      title: input.title,
      message: input.message ?? null,
      expiresAt: input.expiresAt,
      namedAckAt: input.namedAckAt ?? null,
      domainLock: input.domainLock ?? null,
      accessMode: input.accessMode ?? 'email',
      createdAt: input.createdAt,
      ...(input.watermark === undefined ? {} : { watermark: input.watermark }),
    }),
    db
      .insert(shareItems)
      .values(input.videoIds.map((videoId, position) => ({ shareId: id, videoId, position }))),
    ...recipientInserts,
    ...input.audits.map((a) => auditInsert(db, { ...a, targetId: id })),
  ]);
  return id;
}

/** Id, title and status of the videos among `ids` that exist (any status). */
export async function videosById(db: Db, ids: readonly string[]) {
  if (ids.length === 0) return [];
  return db
    .select({ id: videos.id, title: videos.title, status: videos.status })
    .from(videos)
    .where(inArray(videos.id, [...ids]));
}

/** Customers named on each of `videoIds` (A to Z), as flat rows. */
export async function namedCustomersOf(db: Db, videoIds: readonly string[]) {
  if (videoIds.length === 0) return [];
  return db
    .select({ videoId: videoCustomers.videoId, name: customers.name })
    .from(videoCustomers)
    .innerJoin(customers, eq(customers.id, videoCustomers.customerId))
    .where(inArray(videoCustomers.videoId, [...videoIds]))
    .orderBy(sql`${customers.name} COLLATE NOCASE`, customers.id);
}

// ---------------------------------------------------------------- reading

const creatorName = sql<string>`COALESCE(${users.name}, ${users.email})`;

/** The columns of a share the staff API shows: everything except the token hash. */
const publicShareColumns = {
  id: shares.id,
  title: shares.title,
  message: shares.message,
  createdBy: shares.createdBy,
  creatorName,
  createdAt: shares.createdAt,
  expiresAt: shares.expiresAt,
  revokedAt: shares.revokedAt,
  flaggedAt: shares.flaggedAt,
  watermark: shares.watermark,
  namedAckAt: shares.namedAckAt,
  domainLock: shares.domainLock,
  accessMode: shares.accessMode,
};

export type ShareStatusFilter = 'active' | 'expired' | 'revoked';

/**
 * Latest analytics bit under the current consent policy: 1, 0, or null when this viewer has no current receipt.
 * An older policy is not a current choice.
 */
export function latestAnalyticsSql(viewerId: SQLWrapper): SQL {
  return sql`(SELECT analytics FROM viewer_consents WHERE viewer_id = ${viewerId} AND policy_version = ${CONSENT_POLICY_VERSION} ORDER BY decided_at DESC, id DESC LIMIT 1)`;
}

/** A viewer counts unless they declined tracking. No receipt still counts. */
export function countedViewerSql(viewerId: SQLWrapper): SQL {
  return sql`COALESCE(${latestAnalyticsSql(viewerId)}, 1) = 1`;
}

function statusCondition(status: ShareStatusFilter, now: number): SQL | undefined {
  switch (status) {
    case 'revoked':
      return isNotNull(shares.revokedAt);
    case 'expired':
      return and(
        isNull(shares.revokedAt),
        isNotNull(shares.expiresAt),
        sql`${shares.expiresAt} <= ${now}`,
      );
    case 'active':
      return and(
        isNull(shares.revokedAt),
        or(isNull(shares.expiresAt), sql`${shares.expiresAt} > ${now}`),
      );
  }
}

/** One page of shares, newest first, with item, viewer and view counts. `createdBy` limits it to one user's shares. */
export async function list(
  db: Db,
  f: {
    limit: number;
    now: number;
    createdBy?: string;
    status?: ShareStatusFilter | undefined;
    cursor?: { at: number; id: string } | undefined;
  },
) {
  const rows = await db
    .select({
      ...publicShareColumns,
      itemCount: sql<number>`(SELECT count(*) FROM share_items WHERE share_items.share_id = ${shares.id})`,
      viewerCount: sql<number>`(SELECT count(*) FROM viewers WHERE viewers.share_id = ${shares.id} AND ${countedViewerSql(sql`viewers.id`)})`,
      opens: sql<number>`(SELECT COALESCE(sum(opens), 0) FROM view_stats WHERE view_stats.share_id = ${shares.id})`,
      plays: sql<number>`(SELECT COALESCE(sum(plays), 0) FROM view_stats WHERE view_stats.share_id = ${shares.id})`,
    })
    .from(shares)
    .innerJoin(users, eq(users.id, shares.createdBy))
    .where(
      and(
        f.createdBy ? eq(shares.createdBy, f.createdBy) : undefined,
        f.status ? statusCondition(f.status, f.now) : undefined,
        f.cursor
          ? or(
              lt(shares.createdAt, f.cursor.at),
              and(eq(shares.createdAt, f.cursor.at), lt(shares.id, f.cursor.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(shares.createdAt), desc(shares.id))
    .limit(f.limit + 1);
  const items = rows.slice(0, f.limit).map((r) => ({
    ...r,
    itemCount: Number(r.itemCount),
    viewerCount: Number(r.viewerCount),
    opens: Number(r.opens),
    plays: Number(r.plays),
  }));
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: rows.length > f.limit && last ? { at: last.createdAt, id: last.id } : null,
  };
}

/** A share as the staff API shows it (never the token hash), with its creator's display name. */
export async function findPublicById(db: Db, id: string) {
  const [row] = await db
    .select(publicShareColumns)
    .from(shares)
    .innerJoin(users, eq(users.id, shares.createdBy))
    .where(eq(shares.id, id))
    .limit(1);
  return row ?? null;
}

/** The sealed token of a share (null when it has none). Callers authorise first and never log the result. */
export async function tokenEncOf(db: Db, id: string): Promise<string | null> {
  const [row] = await db
    .select({ tokenEnc: shares.tokenEnc })
    .from(shares)
    .where(eq(shares.id, id))
    .limit(1);
  return row?.tokenEnc ?? null;
}

/** The share's videos in order, with what the published version says about them (null columns when there is none). */
export async function itemsOf(db: Db, shareId: string) {
  return db
    .select({
      videoId: shareItems.videoId,
      title: videos.title,
      status: videos.status,
      posterKey: videoVersions.posterKey,
      durationMs: videoVersions.durationMs,
    })
    .from(shareItems)
    .innerJoin(videos, eq(videos.id, shareItems.videoId))
    .leftJoin(videoVersions, eq(videoVersions.id, videos.publishedVersionId))
    .where(eq(shareItems.shareId, shareId))
    .orderBy(shareItems.position);
}

/** The `limit` most recently seen viewers of a share (callers ask for one more than they show to detect truncation). */
export async function viewersOf(db: Db, shareId: string, limit: number) {
  const rows = await db
    .select({
      id: viewers.id,
      email: viewers.email,
      origin: viewers.origin,
      firstVerifiedAt: viewers.firstVerifiedAt,
      lastSeenAt: viewers.lastSeenAt,
      // Qualified: an unqualified "id" inside the consent subquery binds to viewer_consents.id.
      analytics: latestAnalyticsSql(sql`viewers.id`),
    })
    .from(viewers)
    .where(eq(viewers.shareId, shareId))
    .orderBy(desc(viewers.lastSeenAt), desc(viewers.id))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    origin: row.origin,
    firstVerifiedAt: row.firstVerifiedAt,
    lastSeenAt: row.lastSeenAt,
    analytics: row.analytics == null ? null : Number(row.analytics) === 1,
  }));
}

/** View stats of the given viewers only (D1 caps bound parameters, so the id list goes in slices). */
export async function viewStatsFor(db: Db, shareId: string, viewerIds: readonly string[]) {
  const out = [];
  for (let i = 0; i < viewerIds.length; i += 50) {
    out.push(
      ...(await db
        .select({
          viewerId: viewStats.viewerId,
          videoId: viewStats.videoId,
          opens: viewStats.opens,
          plays: viewStats.plays,
          watchedMs: viewStats.watchedMs,
          maxPositionMs: viewStats.maxPositionMs,
          completed: viewStats.completed,
        })
        .from(viewStats)
        .where(
          and(
            eq(viewStats.shareId, shareId),
            inArray(viewStats.viewerId, viewerIds.slice(i, i + 50)),
          ),
        )),
    );
  }
  return out;
}

/** Totals over every viewer of the share, computed in SQL so they stay right beyond any display cap. */
export async function totalsOf(db: Db, shareId: string) {
  const [stats, people] = await Promise.all([
    db
      .select({
        opens: sql<number>`COALESCE(sum(${viewStats.opens}), 0)`,
        plays: sql<number>`COALESCE(sum(${viewStats.plays}), 0)`,
        watchedMs: sql<number>`COALESCE(sum(${viewStats.watchedMs}), 0)`,
      })
      .from(viewStats)
      .where(eq(viewStats.shareId, shareId)),
    db
      .select({
        viewers: sql<number>`count(*)`,
        forwards: sql<number>`COALESCE(sum(${viewers.origin} = 'forward'), 0)`,
      })
      .from(viewers)
      .where(and(eq(viewers.shareId, shareId), countedViewerSql(viewers.id))),
  ]);
  return {
    opens: Number(stats[0]?.opens ?? 0),
    plays: Number(stats[0]?.plays ?? 0),
    watchedMs: Number(stats[0]?.watchedMs ?? 0),
    viewers: Number(people[0]?.viewers ?? 0),
    forwards: Number(people[0]?.forwards ?? 0),
  };
}

export interface VideoCompletionStat {
  videoId: string;
  /** Mean completion 0..1 of the viewers with a stat for this video. Null when nobody has one. */
  average: number | null;
  /** Viewers with a stat row for this video (an open is enough; it is not "pressed play"). */
  started: number;
}

/**
 * Completion over every view-stat row of the share, including viewers the detail page does not list.
 * The ratio matches `completionRatio`: a completed row is 1; otherwise furthest position over the
 * published version's duration, clamped to 0..1, and 0 when that duration is missing or not positive.
 * Duration is read only while the video is still on the screening, which is the same map the viewer
 * rows use. This is one read-only SELECT.
 */
export async function completionOf(
  db: Db,
  shareId: string,
  itemVideoIds: readonly string[],
): Promise<{ average: number | null; byVideo: VideoCompletionStat[] }> {
  const rows = await db.all<{ videoId: string; started: number; ratioSum: number | null }>(sql`
    SELECT vs.video_id AS videoId,
           count(*) AS started,
           sum(
             CASE
               WHEN vs.completed != 0 THEN 1.0
               WHEN si.video_id IS NULL OR vv.duration_ms IS NULL OR vv.duration_ms <= 0 THEN 0.0
               ELSE min(1.0, max(0.0, CAST(vs.max_position_ms AS REAL) / vv.duration_ms))
             END
           ) AS ratioSum
    FROM view_stats vs
    LEFT JOIN share_items si ON si.share_id = vs.share_id AND si.video_id = vs.video_id
    LEFT JOIN videos v ON v.id = vs.video_id
    LEFT JOIN video_versions vv ON vv.id = v.published_version_id AND si.video_id IS NOT NULL
    WHERE vs.share_id = ${shareId}
    GROUP BY vs.video_id`);
  let pairs = 0;
  let ratioSum = 0;
  const byId = new Map<string, { started: number; ratioSum: number }>();
  for (const row of rows) {
    const started = Number(row.started);
    const sum = Number(row.ratioSum ?? 0);
    pairs += started;
    ratioSum += sum;
    byId.set(row.videoId, { started, ratioSum: sum });
  }
  return {
    average: pairs > 0 ? ratioSum / pairs : null,
    byVideo: itemVideoIds.map((videoId) => {
      const row = byId.get(videoId);
      return row && row.started > 0
        ? { videoId, average: row.ratioSum / row.started, started: row.started }
        : { videoId, average: null, started: 0 };
    }),
  };
}

/** The latest `limit` view events, newest first, with the viewer's email. */
export async function timelineOf(db: Db, shareId: string, limit: number) {
  return db
    .select({
      id: viewEvents.id,
      email: viewers.email,
      type: viewEvents.type,
      videoId: viewEvents.videoId,
      at: viewEvents.createdAt,
    })
    .from(viewEvents)
    .innerJoin(viewers, eq(viewers.id, viewEvents.viewerId))
    .where(eq(viewEvents.shareId, shareId))
    .orderBy(desc(viewEvents.createdAt), desc(viewEvents.id))
    .limit(limit);
}

// ---------------------------------------------------------------- changing

/**
 * Sets the expiry of a share that is not revoked, with its audit row, atomically. False when the share is
 * revoked (or gone): then nothing was written. The audit row goes first and carries the same guard as the UPDATE.
 */
export async function setExpiry(
  db: Db,
  input: { shareId: string; expiresAt: number | null; audit: AuditEntry },
): Promise<boolean> {
  const notRevoked = sql`EXISTS (SELECT 1 FROM shares WHERE id = ${input.shareId} AND revoked_at IS NULL)`;
  const [, updated] = await db.batch([
    auditInsertIf(db, input.audit, notRevoked),
    db
      .update(shares)
      .set({ expiresAt: input.expiresAt })
      .where(and(eq(shares.id, input.shareId), isNull(shares.revokedAt)))
      .returning({ id: shares.id }),
  ]);
  return updated.length > 0;
}

/**
 * Sets who can open a share that is not revoked, with its audit row, atomically.
 * False when the share is revoked or gone. `domainLock` is stored as given: public passes null.
 */
export async function setAccess(
  db: Db,
  input: {
    shareId: string;
    accessMode: 'email' | 'public';
    domainLock: string[] | null;
    audit: AuditEntry;
  },
): Promise<boolean> {
  const notRevoked = sql`EXISTS (SELECT 1 FROM shares WHERE id = ${input.shareId} AND revoked_at IS NULL)`;
  const [, updated] = await db.batch([
    auditInsertIf(db, input.audit, notRevoked),
    db
      .update(shares)
      .set({ accessMode: input.accessMode, domainLock: input.domainLock })
      .where(and(eq(shares.id, input.shareId), isNull(shares.revokedAt)))
      .returning({ id: shares.id }),
  ]);
  return updated.length > 0;
}

/**
 * Revokes a share with its audit row, atomically. Idempotent: an already revoked share keeps its first
 * `revoked_at` and gets no second audit row. Resolves to whether this call did the revoking.
 */
export async function revoke(
  db: Db,
  input: { shareId: string; at: number; audit: AuditEntry },
): Promise<boolean> {
  const notRevoked = sql`EXISTS (SELECT 1 FROM shares WHERE id = ${input.shareId} AND revoked_at IS NULL)`;
  const [, updated] = await db.batch([
    auditInsertIf(db, input.audit, notRevoked),
    db
      .update(shares)
      .set({ revokedAt: input.at })
      .where(and(eq(shares.id, input.shareId), isNull(shares.revokedAt)))
      .returning({ id: shares.id }),
  ]);
  return updated.length > 0;
}
