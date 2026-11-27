import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FileType } from '@vision/core';
import { newId } from '@vision/core';
import type { Db } from '../client.js';
import {
  documentOpens,
  documentUploads,
  documentVersions,
  documents,
  shareDocuments,
  shareRecipients,
  shares,
  viewerSessions,
} from '../schema.js';
import { auditInsert, recordAudit, type AuditEntry } from './audit.js';

const RECIPIENTS_PER_INSERT = 30;

export interface ReceivedPart {
  n: number;
  etag: string;
}

export interface NewDocumentUpload {
  documentId: string;
  versionId: string;
  uploadId: string;
  ownerId: string;
  title: string;
  filename: string;
  contentType: string;
  fileType: FileType;
  byteSize: number;
  partSize: number;
  r2Key: string;
  multipartId: string;
  createdAt: number;
}

export interface DocumentUploadRow {
  id: string;
  documentId: string;
  versionId: string;
  ownerId: string;
  r2Key: string;
  multipartId: string;
  byteSize: number;
  partSize: number;
  received: ReceivedPart[];
  status: 'uploading' | 'ready' | 'failed';
}

function parseParts(raw: string): ReceivedPart[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((part) => {
      if (typeof part !== 'object' || part === null) return [];
      const n = (part as { n?: unknown }).n;
      const etag = (part as { etag?: unknown }).etag;
      if (typeof n !== 'number' || typeof etag !== 'string') return [];
      return [{ n, etag }];
    });
  } catch {
    return [];
  }
}

export async function beginUpload(db: Db, input: NewDocumentUpload): Promise<DocumentUploadRow> {
  await db.batch([
    db.insert(documents).values({
      id: input.documentId,
      ownerId: input.ownerId,
      title: input.title,
      status: 'uploading',
      createdAt: input.createdAt,
    }),
    db.insert(documentVersions).values({
      id: input.versionId,
      documentId: input.documentId,
      r2Key: input.r2Key,
      byteSize: input.byteSize,
      contentType: input.contentType,
      fileType: input.fileType,
      filename: input.filename,
      status: 'uploading',
      createdAt: input.createdAt,
    }),
    db.insert(documentUploads).values({
      id: input.uploadId,
      documentId: input.documentId,
      versionId: input.versionId,
      ownerId: input.ownerId,
      r2Key: input.r2Key,
      multipartId: input.multipartId,
      byteSize: input.byteSize,
      partSize: input.partSize,
      receivedParts: '[]',
      status: 'uploading',
      createdAt: input.createdAt,
    }),
  ]);
  return {
    id: input.uploadId,
    documentId: input.documentId,
    versionId: input.versionId,
    ownerId: input.ownerId,
    r2Key: input.r2Key,
    multipartId: input.multipartId,
    byteSize: input.byteSize,
    partSize: input.partSize,
    received: [],
    status: 'uploading',
  };
}

export async function findUpload(db: Db, id: string): Promise<DocumentUploadRow | null> {
  const [row] = await db.select().from(documentUploads).where(eq(documentUploads.id, id)).limit(1);
  if (!row) return null;
  return {
    id: row.id,
    documentId: row.documentId,
    versionId: row.versionId,
    ownerId: row.ownerId,
    r2Key: row.r2Key,
    multipartId: row.multipartId,
    byteSize: row.byteSize,
    partSize: row.partSize,
    received: parseParts(row.receivedParts),
    status: row.status,
  };
}

export async function savePart(db: Db, id: string, parts: readonly ReceivedPart[]): Promise<void> {
  await db
    .update(documentUploads)
    .set({ receivedParts: JSON.stringify(parts) })
    .where(and(eq(documentUploads.id, id), eq(documentUploads.status, 'uploading')));
}

export async function markReady(
  db: Db,
  input: { uploadId: string; documentId: string; versionId: string; audit: AuditEntry },
): Promise<void> {
  await db.batch([
    db
      .update(documentUploads)
      .set({ status: 'ready' })
      .where(eq(documentUploads.id, input.uploadId)),
    db
      .update(documentVersions)
      .set({ status: 'ready' })
      .where(eq(documentVersions.id, input.versionId)),
    db.update(documents).set({ status: 'ready' }).where(eq(documents.id, input.documentId)),
    auditInsert(db, input.audit),
  ]);
}

export async function markFailed(db: Db, upload: DocumentUploadRow): Promise<void> {
  await db.batch([
    db.update(documentUploads).set({ status: 'failed' }).where(eq(documentUploads.id, upload.id)),
    db
      .update(documentVersions)
      .set({ status: 'failed' })
      .where(eq(documentVersions.id, upload.versionId)),
    db.update(documents).set({ status: 'failed' }).where(eq(documents.id, upload.documentId)),
  ]);
}

export interface DocumentListItem {
  id: string;
  title: string;
  fileType: FileType;
  byteSize: number;
  filename: string;
  createdAt: number;
  ownerId: string;
}

export async function listDocuments(db: Db, ownerId: string | null): Promise<DocumentListItem[]> {
  const rows = await db
    .select({
      id: documents.id,
      title: documents.title,
      fileType: documentVersions.fileType,
      byteSize: documentVersions.byteSize,
      filename: documentVersions.filename,
      createdAt: documents.createdAt,
      ownerId: documents.ownerId,
    })
    .from(documents)
    .innerJoin(documentVersions, eq(documentVersions.documentId, documents.id))
    .where(
      and(
        eq(documents.status, 'ready'),
        isNull(documents.deletedAt),
        eq(documentVersions.status, 'ready'),
        ownerId === null ? undefined : eq(documents.ownerId, ownerId),
      ),
    )
    .orderBy(desc(documents.createdAt));
  return rows;
}

export interface DocumentDetail extends DocumentListItem {
  versionId: string;
  contentType: string;
  r2Key: string;
}

export async function findDocument(db: Db, id: string): Promise<DocumentDetail | null> {
  const [row] = await db
    .select({
      id: documents.id,
      title: documents.title,
      fileType: documentVersions.fileType,
      byteSize: documentVersions.byteSize,
      filename: documentVersions.filename,
      createdAt: documents.createdAt,
      ownerId: documents.ownerId,
      versionId: documentVersions.id,
      contentType: documentVersions.contentType,
      r2Key: documentVersions.r2Key,
    })
    .from(documents)
    .innerJoin(documentVersions, eq(documentVersions.documentId, documents.id))
    .where(
      and(
        eq(documents.id, id),
        eq(documents.status, 'ready'),
        isNull(documents.deletedAt),
        eq(documentVersions.status, 'ready'),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function versionKeys(db: Db, documentId: string): Promise<string[]> {
  const rows = await db
    .select({ r2Key: documentVersions.r2Key })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, documentId));
  return rows.map((row) => row.r2Key);
}

export async function softDelete(
  db: Db,
  input: { documentId: string; at: number; audit: AuditEntry },
): Promise<void> {
  await db.batch([
    db
      .update(documents)
      .set({ deletedAt: input.at, status: 'failed' })
      .where(eq(documents.id, input.documentId)),
    auditInsert(db, input.audit),
  ]);
}

export interface NewDocumentShare {
  tokenHash: string;
  tokenEnc: string;
  createdBy: string;
  title: string;
  documentId: string;
  versionId: string;
  expiresAt: number;
  watermark: boolean;
  downloadAllowed: boolean;
  passwordHash: string | null;
  recipients: readonly string[];
  createdAt: number;
  audit: AuditEntry;
}

export async function createDocumentShare(db: Db, input: NewDocumentShare): Promise<string> {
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
      tokenEnc: input.tokenEnc,
      createdBy: input.createdBy,
      title: input.title,
      expiresAt: input.expiresAt,
      watermark: input.watermark,
      createdAt: input.createdAt,
    }),
    db.insert(shareDocuments).values({
      shareId: id,
      documentId: input.documentId,
      versionId: input.versionId,
      downloadAllowed: input.downloadAllowed,
      passwordHash: input.passwordHash,
    }),
    ...recipientInserts,
    auditInsert(db, { ...input.audit, targetId: id }),
  ]);
  return id;
}

export interface ShareLink {
  shareId: string;
  documentId: string;
  versionId: string;
  fileType: FileType;
  filename: string;
  contentType: string;
  byteSize: number;
  r2Key: string;
  downloadAllowed: boolean;
  passwordHash: string | null;
  watermark: boolean;
  /** False when the document was deleted or is not ready. The link then answers as ended. */
  servable: boolean;
}

export async function linkForShare(db: Db, shareId: string): Promise<ShareLink | null> {
  const [row] = await db
    .select({
      shareId: shareDocuments.shareId,
      documentId: shareDocuments.documentId,
      versionId: shareDocuments.versionId,
      fileType: documentVersions.fileType,
      filename: documentVersions.filename,
      contentType: documentVersions.contentType,
      byteSize: documentVersions.byteSize,
      r2Key: documentVersions.r2Key,
      downloadAllowed: shareDocuments.downloadAllowed,
      passwordHash: shareDocuments.passwordHash,
      watermark: shares.watermark,
      documentStatus: documents.status,
      deletedAt: documents.deletedAt,
      versionStatus: documentVersions.status,
    })
    .from(shareDocuments)
    .innerJoin(shares, eq(shares.id, shareDocuments.shareId))
    .innerJoin(documents, eq(documents.id, shareDocuments.documentId))
    .innerJoin(documentVersions, eq(documentVersions.id, shareDocuments.versionId))
    .where(eq(shareDocuments.shareId, shareId))
    .limit(1);
  if (!row) return null;
  return {
    shareId: row.shareId,
    documentId: row.documentId,
    versionId: row.versionId,
    fileType: row.fileType,
    filename: row.filename,
    contentType: row.contentType,
    byteSize: row.byteSize,
    r2Key: row.r2Key,
    downloadAllowed: row.downloadAllowed,
    passwordHash: row.passwordHash,
    watermark: row.watermark,
    servable:
      row.documentStatus === 'ready' && row.deletedAt === null && row.versionStatus === 'ready',
  };
}

export async function passwordHashForShare(db: Db, shareId: string): Promise<string | null> {
  const [row] = await db
    .select({ passwordHash: shareDocuments.passwordHash })
    .from(shareDocuments)
    .where(eq(shareDocuments.shareId, shareId))
    .limit(1);
  return row?.passwordHash ?? null;
}

export async function markPasswordOk(db: Db, sessionHash: string): Promise<void> {
  await db
    .update(viewerSessions)
    .set({ passwordOk: true })
    .where(eq(viewerSessions.idHash, sessionHash));
}

export interface DocumentShareRow {
  id: string;
  title: string | null;
  expiresAt: number | null;
  revokedAt: number | null;
  watermark: boolean;
  downloadAllowed: boolean;
  passwordRequired: boolean;
  createdAt: number;
  opens: number;
  tokenEnc: string | null;
  createdBy: string;
}

export async function sharesForDocument(db: Db, documentId: string): Promise<DocumentShareRow[]> {
  const rows = await db
    .select({
      id: shares.id,
      title: shares.title,
      expiresAt: shares.expiresAt,
      revokedAt: shares.revokedAt,
      watermark: shares.watermark,
      downloadAllowed: shareDocuments.downloadAllowed,
      passwordHash: shareDocuments.passwordHash,
      createdAt: shares.createdAt,
      tokenEnc: shares.tokenEnc,
      createdBy: shares.createdBy,
      opens: sql<number>`(SELECT count(*) FROM document_opens WHERE document_opens.share_id = ${shares.id})`,
    })
    .from(shareDocuments)
    .innerJoin(shares, eq(shares.id, shareDocuments.shareId))
    .where(eq(shareDocuments.documentId, documentId))
    .orderBy(desc(shares.createdAt));
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    watermark: row.watermark,
    downloadAllowed: row.downloadAllowed,
    passwordRequired: row.passwordHash !== null,
    createdAt: row.createdAt,
    opens: Number(row.opens),
    tokenEnc: row.tokenEnc,
    createdBy: row.createdBy,
  }));
}

export async function findOwnedShare(
  db: Db,
  shareId: string,
): Promise<{ id: string; createdBy: string; tokenEnc: string | null; documentId: string } | null> {
  const [row] = await db
    .select({
      id: shares.id,
      createdBy: shares.createdBy,
      tokenEnc: shares.tokenEnc,
      documentId: shareDocuments.documentId,
    })
    .from(shareDocuments)
    .innerJoin(shares, eq(shares.id, shareDocuments.shareId))
    .where(eq(shares.id, shareId))
    .limit(1);
  return row ?? null;
}

/** The first view by this viewer. Later views do not add another open. */
export async function recordOpen(
  db: Db,
  input: { shareId: string; viewerId: string; at: number; audit: AuditEntry },
): Promise<boolean> {
  const inserted = await db
    .insert(documentOpens)
    .values({
      id: newId(input.at),
      shareId: input.shareId,
      viewerId: input.viewerId,
      createdAt: input.at,
    })
    .onConflictDoNothing()
    .returning({ id: documentOpens.id });
  if (inserted.length === 0) return false;
  await recordAudit(db, input.audit);
  return true;
}
