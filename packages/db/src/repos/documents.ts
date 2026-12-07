import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import {
  documentShareItems,
  documentShares,
  documentViewerSessions,
  documentViewers,
  documents,
  users,
} from '../schema.js';
import type { UploadPart } from '../types.js';

export type Document = typeof documents.$inferSelect;
export type DocumentShare = typeof documentShares.$inferSelect;

/** How long a completion claim is held before another caller may take it. */
export const DOCUMENT_CLAIM_LEASE_MS = 15 * 60 * 1000;

export interface NewDocument {
  id: string;
  createdBy: string;
  title: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  r2Key: string;
  r2UploadId: string;
  partSize: number;
  accessMode: 'email' | 'public';
  expiresAt: number | null;
  message: string | null;
  createdAt: number;
}

export interface NewDocumentShare {
  id: string;
  documentId: string;
  createdBy: string;
  tokenHash: string;
  tokenEnc: string;
  accessMode: 'email' | 'public';
  title?: string | null;
  expiresAt: number | null;
  message: string | null;
  createdAt: number;
}

export interface PublicDocument {
  shareId: string;
  documentId: string;
  createdBy: string;
  accessMode: 'email' | 'public';
  shareTitle: string | null;
  expiresAt: number | null;
  revokedAt: number | null;
  message: string | null;
  title: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  r2Key: string;
  senderName: string | null;
  senderEmail: string;
}

export interface OwnedDocumentFileSummary {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export interface OwnedDocument {
  id: string;
  title: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  totalSizeBytes: number;
  fileCount: number;
  files: OwnedDocumentFileSummary[];
  status: 'uploading' | 'ready' | 'aborted';
  createdAt: number;
  shareId: string | null;
  accessMode: 'email' | 'public';
  expiresAt: number | null;
  revokedAt: number | null;
  tokenEnc: string | null;
  message: string | null;
}

function openOrExpiredClaim(at: number) {
  return and(
    eq(documents.status, 'uploading'),
    isNull(documents.completedAt),
    or(isNull(documents.claimedAt), lte(documents.claimedAt, at - DOCUMENT_CLAIM_LEASE_MS)),
  );
}

export async function create(db: Db, input: NewDocument): Promise<void> {
  await db.insert(documents).values({
    ...input,
    parts: [],
    status: 'uploading',
    completedAt: null,
    deletedAt: null,
  });
}

export async function findById(db: Db, id: string): Promise<Document | null> {
  const [row] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  return row ?? null;
}

export async function findManyByIds(db: Db, ids: readonly string[]): Promise<Document[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(documents)
    .where(inArray(documents.id, [...ids]));
}

export async function recordPart(
  db: Db,
  id: string,
  part: UploadPart,
  now: number,
): Promise<boolean> {
  const rows = await db
    .update(documents)
    .set({
      parts: sql`(
        SELECT json_group_array(json(value)) FROM (
          SELECT value FROM json_each(COALESCE(${documents.parts}, '[]'))
            WHERE json_extract(value, '$.partNumber') <> ${part.partNumber}
          UNION ALL SELECT ${JSON.stringify(part)}
        )
      )`,
    })
    .where(and(eq(documents.id, id), openOrExpiredClaim(now)))
    .returning({ id: documents.id });
  return rows.length > 0;
}

export async function claimCompletion(db: Db, id: string, at: number): Promise<boolean> {
  const rows = await db
    .update(documents)
    .set({ claimedAt: at })
    .where(and(eq(documents.id, id), openOrExpiredClaim(at)))
    .returning({ id: documents.id });
  return rows.length > 0;
}

export async function releaseCompletion(db: Db, id: string, claimedAt: number): Promise<boolean> {
  const rows = await db
    .update(documents)
    .set({ claimedAt: null })
    .where(
      and(
        eq(documents.id, id),
        eq(documents.claimedAt, claimedAt),
        eq(documents.status, 'uploading'),
      ),
    )
    .returning({ id: documents.id });
  return rows.length > 0;
}

export async function markReady(
  db: Db,
  id: string,
  claimedAt: number,
  at: number,
): Promise<boolean> {
  const rows = await db
    .update(documents)
    .set({ status: 'ready', completedAt: at })
    .where(
      and(
        eq(documents.id, id),
        eq(documents.claimedAt, claimedAt),
        eq(documents.status, 'uploading'),
      ),
    )
    .returning({ id: documents.id });
  return rows.length > 0;
}

/** Removes an upload that has not completed and is not held by a live claim. */
export async function deleteIncomplete(db: Db, id: string, now: number): Promise<boolean> {
  const rows = await db
    .update(documents)
    .set({ status: 'aborted', r2UploadId: null, deletedAt: now })
    .where(and(eq(documents.id, id), openOrExpiredClaim(now)))
    .returning({ id: documents.id });
  return rows.length > 0;
}

/**
 * Creates a document share and attaches `documentIds` (in order) via `document_share_items`.
 * Defaults to `[input.documentId]` for single-document shares.
 */
export async function insertShare(
  db: Db,
  input: NewDocumentShare,
  documentIds: readonly string[] = [input.documentId],
): Promise<void> {
  const ordered = documentIds.length > 0 ? documentIds : [input.documentId];
  await db.insert(documentShares).values({
    ...input,
    title: input.title ?? null,
  });
  await db.insert(documentShareItems).values(
    ordered.map((documentId, position) => ({
      shareId: input.id,
      documentId,
      position,
    })),
  );
}

/** Finds the share containing `documentId` (works for both primary and bundled secondary documents). */
export async function findShareByDocumentId(
  db: Db,
  documentId: string,
): Promise<DocumentShare | null> {
  const [viaItem] = await db
    .select({ share: documentShares })
    .from(documentShareItems)
    .innerJoin(documentShares, eq(documentShares.id, documentShareItems.shareId))
    .where(eq(documentShareItems.documentId, documentId))
    .limit(1);
  if (viaItem) return viaItem.share;
  const [direct] = await db
    .select()
    .from(documentShares)
    .where(eq(documentShares.documentId, documentId))
    .limit(1);
  return direct ?? null;
}

/** Returns any document IDs from `documentIds` that are already attached to a share. */
export async function findSharedDocumentIds(
  db: Db,
  documentIds: readonly string[],
): Promise<string[]> {
  if (documentIds.length === 0) return [];
  const rows = await db
    .select({ documentId: documentShareItems.documentId })
    .from(documentShareItems)
    .where(inArray(documentShareItems.documentId, [...documentIds]));
  return rows.map((row) => row.documentId);
}

export async function findShareById(db: Db, id: string): Promise<DocumentShare | null> {
  const [row] = await db.select().from(documentShares).where(eq(documentShares.id, id)).limit(1);
  return row ?? null;
}

/** Lists all non-deleted ready documents belonging to a share, in bundle position order. */
export async function listDocumentsByShareId(db: Db, shareId: string): Promise<Document[]> {
  const rows = await db
    .select({ doc: documents })
    .from(documentShareItems)
    .innerJoin(documents, eq(documents.id, documentShareItems.documentId))
    .where(
      and(
        eq(documentShareItems.shareId, shareId),
        eq(documents.status, 'ready'),
        isNull(documents.deletedAt),
      ),
    )
    .orderBy(asc(documentShareItems.position));
  return rows.map((row) => row.doc);
}

/** Verifies `documentId` belongs to `shareId` and is ready (prevents cross-share file access). */
export async function findDocumentInShare(
  db: Db,
  shareId: string,
  documentId: string,
): Promise<Document | null> {
  const [row] = await db
    .select({ doc: documents })
    .from(documentShareItems)
    .innerJoin(documents, eq(documents.id, documentShareItems.documentId))
    .where(
      and(
        eq(documentShareItems.shareId, shareId),
        eq(documentShareItems.documentId, documentId),
        eq(documents.status, 'ready'),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1);
  return row?.doc ?? null;
}

export async function findByTokenHash(db: Db, tokenHash: string): Promise<PublicDocument | null> {
  const [row] = await db
    .select({
      shareId: documentShares.id,
      documentId: documents.id,
      createdBy: documentShares.createdBy,
      accessMode: documentShares.accessMode,
      shareTitle: documentShares.title,
      expiresAt: documentShares.expiresAt,
      revokedAt: documentShares.revokedAt,
      message: documentShares.message,
      title: documents.title,
      filename: documents.filename,
      contentType: documents.contentType,
      sizeBytes: documents.sizeBytes,
      r2Key: documents.r2Key,
      senderName: users.name,
      senderEmail: users.email,
    })
    .from(documentShares)
    .innerJoin(documents, eq(documents.id, documentShares.documentId))
    .innerJoin(users, eq(users.id, documentShares.createdBy))
    .where(and(eq(documentShares.tokenHash, tokenHash), eq(documents.status, 'ready')))
    .limit(1);
  return row ?? null;
}

export async function listOwned(db: Db, userId: string): Promise<OwnedDocument[]> {
  const rows = await db
    .select({
      id: documents.id,
      title: sql<string>`coalesce(${documentShares.title}, ${documents.title})`,
      filename: documents.filename,
      contentType: documents.contentType,
      sizeBytes: documents.sizeBytes,
      status: documents.status,
      createdAt: documents.createdAt,
      shareId: documentShares.id,
      accessMode: sql<string>`coalesce(${documentShares.accessMode}, ${documents.accessMode})`,
      expiresAt: sql<number | null>`coalesce(${documentShares.expiresAt}, ${documents.expiresAt})`,
      revokedAt: documentShares.revokedAt,
      tokenEnc: documentShares.tokenEnc,
      message: sql<string | null>`coalesce(${documentShares.message}, ${documents.message})`,
      itemPosition: documentShareItems.position,
    })
    .from(documents)
    .leftJoin(documentShareItems, eq(documentShareItems.documentId, documents.id))
    .leftJoin(documentShares, eq(documentShares.id, documentShareItems.shareId))
    .where(
      and(
        eq(documents.createdBy, userId),
        isNull(documents.deletedAt),
        or(isNull(documentShareItems.position), eq(documentShareItems.position, 0)),
      ),
    )
    .orderBy(desc(documents.createdAt))
    .limit(100);

  const shareIds = [
    ...new Set(rows.map((row) => row.shareId).filter((id): id is string => id !== null)),
  ];
  const filesByShare = new Map<string, OwnedDocumentFileSummary[]>();
  if (shareIds.length > 0) {
    const itemRows = await db
      .select({
        shareId: documentShareItems.shareId,
        id: documents.id,
        filename: documents.filename,
        contentType: documents.contentType,
        sizeBytes: documents.sizeBytes,
      })
      .from(documentShareItems)
      .innerJoin(documents, eq(documents.id, documentShareItems.documentId))
      .where(and(inArray(documentShareItems.shareId, shareIds), isNull(documents.deletedAt)))
      .orderBy(asc(documentShareItems.shareId), asc(documentShareItems.position));
    for (const item of itemRows) {
      const list = filesByShare.get(item.shareId) ?? [];
      list.push({
        id: item.id,
        filename: item.filename,
        contentType: item.contentType,
        sizeBytes: item.sizeBytes,
      });
      filesByShare.set(item.shareId, list);
    }
  }

  return rows.flatMap((row) => {
    if (row.status !== 'uploading' && row.status !== 'ready' && row.status !== 'aborted') return [];
    const accessMode = row.accessMode === 'public' ? 'public' : 'email';
    const files = (row.shareId ? filesByShare.get(row.shareId) : undefined) ?? [
      {
        id: row.id,
        filename: row.filename,
        contentType: row.contentType,
        sizeBytes: row.sizeBytes,
      },
    ];
    const totalSizeBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
    return [
      {
        id: row.id,
        title: row.title,
        filename: row.filename,
        contentType: row.contentType,
        sizeBytes: row.sizeBytes,
        totalSizeBytes,
        fileCount: files.length,
        files,
        status: row.status,
        createdAt: row.createdAt,
        shareId: row.shareId,
        accessMode,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt,
        tokenEnc: row.tokenEnc,
        message: row.message,
      },
    ];
  });
}

/** Sets the mode on a share that is still open. False when it is missing or already revoked. */
export async function setAccess(
  db: Db,
  shareId: string,
  accessMode: 'email' | 'public',
): Promise<boolean> {
  const rows = await db
    .update(documentShares)
    .set({ accessMode })
    .where(and(eq(documentShares.id, shareId), isNull(documentShares.revokedAt)))
    .returning({ id: documentShares.id });
  return rows.length > 0;
}

export async function revoke(db: Db, shareId: string, at: number): Promise<boolean> {
  const rows = await db
    .update(documentShares)
    .set({ revokedAt: at })
    .where(and(eq(documentShares.id, shareId), isNull(documentShares.revokedAt)))
    .returning({ id: documentShares.id });
  return rows.length > 0;
}

export async function ensureViewer(
  db: Db,
  input: { id: string; shareId: string; email: string; domain: string; at: number },
): Promise<{ id: string }> {
  const [existing] = await db
    .select({ id: documentViewers.id })
    .from(documentViewers)
    .where(and(eq(documentViewers.shareId, input.shareId), eq(documentViewers.email, input.email)))
    .limit(1);
  if (existing) {
    await db
      .update(documentViewers)
      .set({ lastSeenAt: input.at })
      .where(eq(documentViewers.id, existing.id));
    return existing;
  }
  await db.insert(documentViewers).values({
    id: input.id,
    shareId: input.shareId,
    email: input.email,
    domain: input.domain,
    firstVerifiedAt: input.at,
    lastSeenAt: input.at,
  });
  return { id: input.id };
}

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
  await db.insert(documentViewerSessions).values(input);
}

export async function findSession(
  db: Db,
  hashes: readonly string[],
  shareId: string,
  now: number,
): Promise<{ viewerId: string; email: string } | null> {
  if (hashes.length === 0) return null;
  const rows = await db
    .select({
      viewerId: documentViewerSessions.viewerId,
      email: documentViewers.email,
      createdAt: documentViewerSessions.createdAt,
    })
    .from(documentViewerSessions)
    .innerJoin(documentViewers, eq(documentViewers.id, documentViewerSessions.viewerId))
    .where(
      and(
        eq(documentViewerSessions.shareId, shareId),
        sql`${documentViewerSessions.idHash} IN (${sql.join(
          hashes.map((hash) => sql`${hash}`),
          sql`, `,
        )})`,
        sql`${documentViewerSessions.expiresAt} > ${now}`,
      ),
    )
    .orderBy(desc(documentViewerSessions.createdAt))
    .limit(1);
  const row = rows[0];
  return row ? { viewerId: row.viewerId, email: row.email } : null;
}

export async function listViewers(
  db: Db,
  shareId: string,
): Promise<{ email: string; firstVerifiedAt: number; lastSeenAt: number }[]> {
  return db
    .select({
      email: documentViewers.email,
      firstVerifiedAt: documentViewers.firstVerifiedAt,
      lastSeenAt: documentViewers.lastSeenAt,
    })
    .from(documentViewers)
    .where(eq(documentViewers.shareId, shareId))
    .orderBy(desc(documentViewers.lastSeenAt))
    .limit(100);
}

export interface AdminDocumentRow extends OwnedDocument {
  ownerId: string;
  ownerName: string | null;
  ownerEmail: string;
  viewerCount: number;
}

/**
 * Lists all non-deleted top-level documents and multi-file bundles across all users for the
 * admin storage management console, with batched file summaries and viewer counts (zero N+1).
 */
export async function listAllAdmin(db: Db): Promise<AdminDocumentRow[]> {
  const rows = await db
    .select({
      id: documents.id,
      title: sql<string>`coalesce(${documentShares.title}, ${documents.title})`,
      filename: documents.filename,
      contentType: documents.contentType,
      sizeBytes: documents.sizeBytes,
      status: documents.status,
      createdAt: documents.createdAt,
      shareId: documentShares.id,
      accessMode: sql<string>`coalesce(${documentShares.accessMode}, ${documents.accessMode})`,
      expiresAt: sql<number | null>`coalesce(${documentShares.expiresAt}, ${documents.expiresAt})`,
      revokedAt: documentShares.revokedAt,
      tokenEnc: documentShares.tokenEnc,
      message: sql<string | null>`coalesce(${documentShares.message}, ${documents.message})`,
      ownerId: users.id,
      ownerName: users.name,
      ownerEmail: users.email,
    })
    .from(documents)
    .innerJoin(users, eq(users.id, documents.createdBy))
    .leftJoin(documentShareItems, eq(documentShareItems.documentId, documents.id))
    .leftJoin(documentShares, eq(documentShares.id, documentShareItems.shareId))
    .where(
      and(
        isNull(documents.deletedAt),
        or(isNull(documentShareItems.position), eq(documentShareItems.position, 0)),
      ),
    )
    .orderBy(desc(documents.createdAt))
    .limit(500);

  const shareIds = [
    ...new Set(rows.map((row) => row.shareId).filter((id): id is string => id !== null)),
  ];
  const filesByShare = new Map<string, OwnedDocumentFileSummary[]>();
  const viewersByShare = new Map<string, number>();

  if (shareIds.length > 0) {
    const [itemRows, viewerRows] = await Promise.all([
      db
        .select({
          shareId: documentShareItems.shareId,
          id: documents.id,
          filename: documents.filename,
          contentType: documents.contentType,
          sizeBytes: documents.sizeBytes,
        })
        .from(documentShareItems)
        .innerJoin(documents, eq(documents.id, documentShareItems.documentId))
        .where(and(inArray(documentShareItems.shareId, shareIds), isNull(documents.deletedAt)))
        .orderBy(asc(documentShareItems.shareId), asc(documentShareItems.position)),
      db
        .select({
          shareId: documentViewers.shareId,
          count: sql<number>`count(*)`,
        })
        .from(documentViewers)
        .where(inArray(documentViewers.shareId, shareIds))
        .groupBy(documentViewers.shareId),
    ]);

    for (const item of itemRows) {
      const list = filesByShare.get(item.shareId) ?? [];
      list.push({
        id: item.id,
        filename: item.filename,
        contentType: item.contentType,
        sizeBytes: item.sizeBytes,
      });
      filesByShare.set(item.shareId, list);
    }
    for (const row of viewerRows) {
      viewersByShare.set(row.shareId, Number(row.count));
    }
  }

  return rows.flatMap((row) => {
    if (row.status !== 'uploading' && row.status !== 'ready' && row.status !== 'aborted') return [];
    const accessMode = row.accessMode === 'public' ? 'public' : 'email';
    const files = (row.shareId ? filesByShare.get(row.shareId) : undefined) ?? [
      {
        id: row.id,
        filename: row.filename,
        contentType: row.contentType,
        sizeBytes: row.sizeBytes,
      },
    ];
    const totalSizeBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
    return [
      {
        id: row.id,
        title: row.title,
        filename: row.filename,
        contentType: row.contentType,
        sizeBytes: row.sizeBytes,
        totalSizeBytes,
        fileCount: files.length,
        files,
        status: row.status,
        createdAt: row.createdAt,
        shareId: row.shareId,
        accessMode,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt,
        tokenEnc: row.tokenEnc,
        message: row.message,
        ownerId: row.ownerId,
        ownerName: row.ownerName,
        ownerEmail: row.ownerEmail,
        viewerCount: row.shareId ? (viewersByShare.get(row.shareId) ?? 0) : 0,
      },
    ];
  });
}

/** Lists every document linked to a share regardless of upload status (used for full admin deletion). */
export async function listAllDocumentsByShareId(db: Db, shareId: string): Promise<Document[]> {
  const rows = await db
    .select({ doc: documents })
    .from(documentShareItems)
    .innerJoin(documents, eq(documents.id, documentShareItems.documentId))
    .where(eq(documentShareItems.shareId, shareId))
    .orderBy(asc(documentShareItems.position));
  return rows.map((row) => row.doc);
}

/**
 * Permanently removes the specified shares (cascading share items, viewers, sessions, OTPs)
 * and document rows from D1. Call after freeing R2 bytes / aborting open multipart uploads.
 */
export async function deleteDocumentsAndShares(
  db: Db,
  input: { shareIds: readonly string[]; documentIds: readonly string[] },
): Promise<void> {
  if (input.shareIds.length > 0) {
    await db.delete(documentShares).where(inArray(documentShares.id, [...input.shareIds]));
  }
  if (input.documentIds.length > 0) {
    await db.delete(documents).where(inArray(documents.id, [...input.documentIds]));
  }
}

/**
 * Removes one document from a multi-file bundle share without breaking the remaining files.
 * If the removed file was the share's anchor (`documentShares.documentId`), re-anchors to the
 * next remaining file and normalizes positions so position 0 always stays visible in listings.
 */
export async function deleteSingleDocumentFromShare(
  db: Db,
  shareId: string,
  documentId: string,
): Promise<{ shareDeleted: boolean }> {
  const remaining = await db
    .select({ documentId: documentShareItems.documentId })
    .from(documentShareItems)
    .where(
      and(
        eq(documentShareItems.shareId, shareId),
        sql`${documentShareItems.documentId} <> ${documentId}`,
      ),
    )
    .orderBy(asc(documentShareItems.position));

  if (remaining.length === 0) {
    await deleteDocumentsAndShares(db, { shareIds: [shareId], documentIds: [documentId] });
    return { shareDeleted: true };
  }

  const nextPrimary = remaining[0]!.documentId;
  await db
    .update(documentShares)
    .set({ documentId: nextPrimary })
    .where(and(eq(documentShares.id, shareId), eq(documentShares.documentId, documentId)));
  await db
    .delete(documentShareItems)
    .where(
      and(eq(documentShareItems.shareId, shareId), eq(documentShareItems.documentId, documentId)),
    );
  for (let i = 0; i < remaining.length; i++) {
    await db
      .update(documentShareItems)
      .set({ position: i })
      .where(
        and(
          eq(documentShareItems.shareId, shareId),
          eq(documentShareItems.documentId, remaining[i]!.documentId),
        ),
      );
  }
  await db.delete(documents).where(eq(documents.id, documentId));
  return { shareDeleted: false };
}
