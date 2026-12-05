import { analyticsAllowed, newId, type RightsAudience } from '@vision/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import {
  shareItems,
  shareRecipients,
  shares,
  users,
  videoAnalysis,
  videoRights,
  videos,
  videoVersions,
  viewEvents,
  viewers,
  viewerSessions,
} from '../schema.js';
import type { ViewerEventType } from '@vision/core';
import { insertOnce } from './notifications.js';
import { latestConsent } from './rooms.js';
import { latestAnalyticsSql } from './shares.js';
import { viewStatUpsert, type ViewStatDelta } from './stats.js';

/** Everything the public Screening pages show of a share. The token hash is not among the columns. */
export async function findShareByTokenHash(db: Db, tokenHash: string) {
  const [row] = await db
    .select({
      id: shares.id,
      title: shares.title,
      message: shares.message,
      expiresAt: shares.expiresAt,
      revokedAt: shares.revokedAt,
      watermark: shares.watermark,
      domainLock: shares.domainLock,
      accessMode: shares.accessMode,
      createdBy: shares.createdBy,
      senderName: sql<string>`COALESCE(${users.name}, ${users.email})`,
      senderEmail: users.email,
    })
    .from(shares)
    .innerJoin(users, eq(users.id, shares.createdBy))
    .where(eq(shares.tokenHash, tokenHash))
    .limit(1);
  return row ?? null;
}

/**
 * Every story on the share, in the sender's order, with the audience recorded now. A missing rights
 * row has a null audience. The landing count and the buyer title both use this read.
 */
export async function buyerShareFacts(db: Db, shareId: string) {
  return db
    .select({
      title: videos.title,
      audience: videoRights.audience,
    })
    .from(shareItems)
    .innerJoin(videos, eq(videos.id, shareItems.videoId))
    .leftJoin(videoRights, eq(videoRights.videoId, shareItems.videoId))
    .where(eq(shareItems.shareId, shareId))
    .orderBy(shareItems.position);
}

/** The recorded audience, or null when the story has no rights row. */
export async function audienceOf(db: Db, videoId: string): Promise<RightsAudience | null> {
  const [row] = await db
    .select({ audience: videoRights.audience })
    .from(videoRights)
    .where(eq(videoRights.videoId, videoId))
    .limit(1);
  return row?.audience ?? null;
}

export interface EnsuredViewer {
  id: string;
  origin: 'invited' | 'forward';
  /** True only for the call that inserted the viewer. */
  created: boolean;
}

/**
 * The viewer for (share, email), created on first verification. `origin` is `invited` when the address is on the
 * recipient list, else `forward`. A newly created forward and its creator notification commit in one atomic
 * batch, and the notification's id is derived from (creator, viewer), so a forward notifies exactly once even
 * when two verifications race. An existing viewer only has `last_seen_at` moved forward.
 */
export async function ensureViewer(
  db: Db,
  input: {
    shareId: string;
    email: string;
    domain: string;
    /** The share's creator, notified of a new forward. */
    creatorId: string;
    at: number;
  },
): Promise<EnsuredViewer> {
  const [recipient] = await db
    .select({ email: shareRecipients.email })
    .from(shareRecipients)
    .where(and(eq(shareRecipients.shareId, input.shareId), eq(shareRecipients.email, input.email)))
    .limit(1);
  const origin = recipient ? 'invited' : 'forward';
  const id = newId(input.at);

  const insert = db
    .insert(viewers)
    .values({
      id,
      shareId: input.shareId,
      email: input.email,
      domain: input.domain,
      origin,
      firstVerifiedAt: input.at,
      lastSeenAt: input.at,
    })
    .onConflictDoNothing()
    .returning({ id: viewers.id });
  const notify =
    origin === 'forward'
      ? await insertOnce(
          db,
          [
            {
              userId: input.creatorId,
              kind: 'share_forwarded',
              payload: {
                shareId: input.shareId,
                viewerId: id,
                email: input.email,
                domain: input.domain,
              },
              at: input.at,
            },
          ],
          sql`EXISTS (SELECT 1 FROM viewers WHERE id = ${id})`,
        )
      : [];
  const [inserted] = await db.batch([insert, ...notify]);
  if (inserted.length > 0) return { id, origin, created: true };

  const [existing] = await db
    .update(viewers)
    .set({ lastSeenAt: sql`max(${viewers.lastSeenAt}, ${input.at})` })
    .where(and(eq(viewers.shareId, input.shareId), eq(viewers.email, input.email)))
    .returning({ id: viewers.id, origin: viewers.origin });
  if (!existing) throw new Error('viewers: row missing after conflicting insert');
  return { id: existing.id, origin: existing.origin, created: false };
}

/** `idHash` is the HMAC of the cookie token; the token itself is never stored. */
export async function createSession(
  db: Db,
  input: {
    idHash: string;
    viewerId: string;
    shareId: string;
    expiresAt: number;
    createdAt: number;
  },
): Promise<void> {
  await db.insert(viewerSessions).values(input);
}

/**
 * The live session among `idHashes` that belongs to `shareId`, preferring the earliest hash in the list (the
 * newest cookie token). Sessions of other shares, expired ones and unknown hashes all resolve to nothing.
 */
export async function findSession(
  db: Db,
  idHashes: readonly string[],
  shareId: string,
  now: number,
) {
  if (idHashes.length === 0) return null;
  const rows = await db
    .select({
      idHash: viewerSessions.idHash,
      viewerId: viewerSessions.viewerId,
      email: viewers.email,
      expiresAt: viewerSessions.expiresAt,
    })
    .from(viewerSessions)
    .innerJoin(viewers, eq(viewers.id, viewerSessions.viewerId))
    .where(
      and(
        inArray(viewerSessions.idHash, [...idHashes]),
        eq(viewerSessions.shareId, shareId),
        sql`${viewerSessions.expiresAt} > ${now}`,
      ),
    );
  for (const hash of idHashes) {
    const row = rows.find((r) => r.idHash === hash);
    if (row) return row;
  }
  return null;
}

/**
 * The session for this share among `idHashes`, even after it has expired. Used only so a viewer who still holds
 * their cookie can withdraw once the screening itself has ended. Playback keeps the live-session lookup.
 */
export async function findSessionForWithdrawal(
  db: Db,
  idHashes: readonly string[],
  shareId: string,
) {
  if (idHashes.length === 0) return null;
  const rows = await db
    .select({
      idHash: viewerSessions.idHash,
      viewerId: viewerSessions.viewerId,
    })
    .from(viewerSessions)
    .where(and(inArray(viewerSessions.idHash, [...idHashes]), eq(viewerSessions.shareId, shareId)));
  for (const hash of idHashes) {
    const row = rows.find((r) => r.idHash === hash);
    if (row) return row;
  }
  return null;
}

/** The share's videos in order. Only a published video has a version, duration, poster or chapters. */
export async function reelOf(db: Db, shareId: string) {
  return db
    .select({
      videoId: shareItems.videoId,
      title: videos.title,
      status: videos.status,
      durationMs: videoVersions.durationMs,
      chapters: videoAnalysis.chapters,
    })
    .from(shareItems)
    .innerJoin(videos, eq(videos.id, shareItems.videoId))
    .leftJoin(videoVersions, eq(videoVersions.id, videos.publishedVersionId))
    .leftJoin(videoAnalysis, eq(videoAnalysis.versionId, videos.publishedVersionId))
    .where(eq(shareItems.shareId, shareId))
    .orderBy(shareItems.position);
}

/** One video of a share with its published version (nulls without one); null when the share does not list it. */
export async function itemOf(db: Db, shareId: string, videoId: string) {
  const [row] = await db
    .select({
      videoId: shareItems.videoId,
      status: videos.status,
      versionId: videoVersions.id,
      durationMs: videoVersions.durationMs,
      hlsPrefix: videoVersions.hlsPrefix,
      posterKey: videoVersions.posterKey,
      audience: videoRights.audience,
    })
    .from(shareItems)
    .innerJoin(videos, eq(videos.id, shareItems.videoId))
    .leftJoin(videoVersions, eq(videoVersions.id, videos.publishedVersionId))
    .leftJoin(videoRights, eq(videoRights.videoId, shareItems.videoId))
    .where(and(eq(shareItems.shareId, shareId), eq(shareItems.videoId, videoId)))
    .limit(1);
  return row ?? null;
}

/**
 * What a viewer's playback request depends on, when the viewer belongs to the share and the share still lists the
 * video. Null when any of those links is gone. `email` is the stored address, including an erase marker.
 * `invited` is true when that address is on the recipient list. `domainLock` is the share's lock, or null.
 */
export async function grantContext(
  db: Db,
  input: { shareId: string; viewerId: string; videoId: string },
) {
  const [row] = await db
    .select({
      expiresAt: shares.expiresAt,
      revokedAt: shares.revokedAt,
      email: viewers.email,
      domainLock: shares.domainLock,
      recipientEmail: shareRecipients.email,
    })
    .from(shares)
    .innerJoin(viewers, and(eq(viewers.id, input.viewerId), eq(viewers.shareId, shares.id)))
    .innerJoin(
      shareItems,
      and(eq(shareItems.shareId, shares.id), eq(shareItems.videoId, input.videoId)),
    )
    .leftJoin(
      shareRecipients,
      and(eq(shareRecipients.shareId, shares.id), eq(shareRecipients.email, viewers.email)),
    )
    .where(eq(shares.id, input.shareId))
    .limit(1);
  if (!row) return null;
  const { recipientEmail, ...facts } = row;
  return { ...facts, invited: recipientEmail !== null };
}

/**
 * Facts a fully public playback grant re-checks. Null when the share does not list the video.
 * The caller still requires `accessMode === 'public'` and an active share.
 */
export async function publicGrantContext(db: Db, input: { shareId: string; videoId: string }) {
  const [row] = await db
    .select({
      expiresAt: shares.expiresAt,
      revokedAt: shares.revokedAt,
      accessMode: shares.accessMode,
      domainLock: shares.domainLock,
    })
    .from(shares)
    .innerJoin(
      shareItems,
      and(eq(shareItems.shareId, shares.id), eq(shareItems.videoId, input.videoId)),
    )
    .where(eq(shares.id, input.shareId))
    .limit(1);
  return row ?? null;
}

/** Latest current-policy receipt is allow. Same lookup the counts use; 1 is the stored allow bit. */
function currentAllowSql(viewerId: string) {
  return sql`${latestAnalyticsSql(sql`${viewerId}`)} = 1`;
}

/** Appends the event, folds it into the (share, viewer, video) aggregate and moves `last_seen_at`, in one batch. */
export async function recordEvent(
  db: Db,
  input: {
    shareId: string;
    viewerId: string;
    videoId: string;
    type: ViewerEventType;
    positionMs: number;
    watchedMs: number;
    delta: Omit<ViewStatDelta, 'at'>;
    at: number;
  },
): Promise<void> {
  const { shareId, viewerId, videoId, at } = input;
  // Fast path. The batch predicate below is the gate a withdrawal can still pass if it commits after this read.
  if (!analyticsAllowed(await latestConsent(db, viewerId))) return;
  const eventId = newId(at);
  await db.batch([
    viewStatUpsert(
      db,
      { shareId, viewerId, videoId },
      { ...input.delta, at },
      currentAllowSql(viewerId),
    ),
    db.insert(viewEvents).select(sql`
      select ${eventId}, ${shareId}, ${viewerId}, ${videoId}, ${input.type},
        ${input.positionMs}, ${input.watchedMs}, ${at}
      where ${currentAllowSql(viewerId)}
    `),
    db
      .update(viewers)
      .set({ lastSeenAt: sql`max(${viewers.lastSeenAt}, ${at})` })
      .where(and(eq(viewers.id, viewerId), currentAllowSql(viewerId))),
  ]);
}

/** Which of `idHashes` are live sessions (any share), with the share each belongs to. */
export async function liveSessions(db: Db, idHashes: readonly string[], now: number) {
  if (idHashes.length === 0) return [];
  return db
    .select({ idHash: viewerSessions.idHash, shareId: viewerSessions.shareId })
    .from(viewerSessions)
    .where(
      and(inArray(viewerSessions.idHash, [...idHashes]), sql`${viewerSessions.expiresAt} > ${now}`),
    );
}
