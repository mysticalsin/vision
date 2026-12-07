import {
  AppError,
  PurgeDocumentsBody,
  abortOrRemember,
  assertCan,
  decryptShareToken,
  describeDocumentFile,
  shareState,
  summarizeBundleSafety,
  type DocumentFileCategory,
} from '@vision/core';
import { documents, recordAudit, uploadAborts } from '@vision/db';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson } from '../validate.js';
import { inspectDocument } from './document-delivery.js';

/** Incomplete uploads older than 1 hour are considered stale and eligible for space reclamation. */
const STALE_UPLOAD_MS = 60 * 60 * 1000;

const CATEGORY_LABELS: Readonly<Record<DocumentFileCategory, string>> = {
  installer: 'Installers & Executables',
  document: 'Documents & PDFs',
  video: 'Video',
  audio: 'Audio',
  image: 'Images',
  archive: 'Archives',
  code: 'Web & Code',
  file: 'Other Files',
};

type AdminStatus = 'active' | 'expired' | 'revoked' | 'uploading';

function effectiveStatus(row: documents.AdminDocumentRow, now: number): AdminStatus {
  if (row.status !== 'ready') return 'uploading';
  return shareState({ expiresAt: row.expiresAt, revokedAt: row.revokedAt }, now);
}

function isReclaimable(row: documents.AdminDocumentRow, status: AdminStatus, now: number): boolean {
  if (status === 'expired' || status === 'revoked') return true;
  if (row.status === 'aborted') return true;
  if (row.status === 'uploading' && row.createdAt <= now - STALE_UPLOAD_MS) return true;
  return false;
}

/**
 * Admin document & storage management (`/api/admin/documents*`).
 * Protected by `requireAdmin` mounted on `/api/admin/*` in `app.ts` plus explicit `platform.admin`
 * action checks. Physically frees R2 object storage and aborts open multipart uploads on delete.
 */
export function adminDocumentRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, storage, clock, config } = deps;

  async function shareUrl(tokenEnc: string | null): Promise<string | null> {
    if (!tokenEnc) return null;
    const token = await decryptShareToken(config.secrets.shareLinkKey, tokenEnc);
    return token ? `${config.appOrigin}/files/${token}` : null;
  }

  async function reclaimStorage(docs: readonly documents.Document[], actorId: string, now: number) {
    for (const doc of docs) {
      if (doc.status === 'uploading' && doc.r2UploadId !== null) {
        await abortOrRemember(
          {
            storage,
            memory: { remember: (remembered) => uploadAborts.remember(db, remembered) },
            log: (event, data) => console.warn(event, JSON.stringify(data)),
            now,
          },
          { key: doc.r2Key, r2UploadId: doc.r2UploadId, ownerId: actorId },
        );
      }
      await storage.deletePrefix(`documents/${doc.id}/`);
    }
  }

  app.get('/api/admin/documents', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'share.read_all');
    const now = clock.now();

    const statusFilter = c.req.query('status') ?? 'all';
    const creatorFilter = c.req.query('creator') ?? '';
    const query = (c.req.query('q') ?? '').trim().toLowerCase();
    const sort = c.req.query('sort') ?? 'size_desc';

    const rows = await documents.listAllAdmin(db);

    // Compute workspace-wide storage summary before applying view filters so totals stay stable.
    let totalBytes = 0;
    let totalFiles = 0;
    let activeCount = 0;
    let activeBytes = 0;
    let expiredCount = 0;
    let expiredBytes = 0;
    let revokedCount = 0;
    let revokedBytes = 0;
    let uploadingCount = 0;
    let uploadingBytes = 0;
    let reclaimableCount = 0;
    let reclaimableBytes = 0;
    const categoryTotals = new Map<DocumentFileCategory, { files: number; bytes: number }>();

    const enriched = await Promise.all(
      rows.map(async (row) => {
        const status = effectiveStatus(row, now);
        const reclaimable = isReclaimable(row, status, now);
        totalBytes += row.totalSizeBytes;
        totalFiles += row.fileCount;
        if (status === 'active') {
          activeCount += 1;
          activeBytes += row.totalSizeBytes;
        } else if (status === 'expired') {
          expiredCount += 1;
          expiredBytes += row.totalSizeBytes;
        } else if (status === 'revoked') {
          revokedCount += 1;
          revokedBytes += row.totalSizeBytes;
        } else {
          uploadingCount += 1;
          uploadingBytes += row.totalSizeBytes;
        }
        if (reclaimable) {
          reclaimableCount += 1;
          reclaimableBytes += row.totalSizeBytes;
        }

        const files = row.files.map((file) => {
          const meta = describeDocumentFile(file.filename, file.contentType);
          const bucket = categoryTotals.get(meta.category) ?? { files: 0, bytes: 0 };
          bucket.files += 1;
          bucket.bytes += file.sizeBytes;
          categoryTotals.set(meta.category, bucket);
          return {
            id: file.id,
            filename: file.filename,
            contentType: file.contentType,
            size: file.sizeBytes,
            ...inspectDocument(file.filename, file.contentType, file.sizeBytes),
          };
        });
        const primary = files[0]!;
        const safety =
          files.length > 1
            ? summarizeBundleSafety(files.map((file) => file.safety))
            : primary.safety;

        return {
          id: row.id,
          title: row.title,
          filename: row.filename,
          contentType: row.contentType,
          size: row.sizeBytes,
          totalSize: row.totalSizeBytes,
          fileCount: row.fileCount,
          files,
          documentStatus: row.status,
          status,
          reclaimable,
          accessMode: row.accessMode,
          createdAt: row.createdAt,
          expiresAt: row.expiresAt,
          revokedAt: row.revokedAt,
          shareId: row.shareId,
          url: await shareUrl(row.tokenEnc),
          viewerCount: row.viewerCount,
          owner: {
            id: row.ownerId,
            name: row.ownerName,
            email: row.ownerEmail,
          },
          fileType: primary.fileType,
          safety,
          previewKind: primary.previewKind,
          preview: primary.preview,
        };
      }),
    );

    const byCategory = [...categoryTotals.entries()]
      .map(([category, stats]) => ({
        category,
        label: CATEGORY_LABELS[category],
        files: stats.files,
        bytes: stats.bytes,
      }))
      .sort((a, b) => b.bytes - a.bytes);

    let items = enriched;
    if (statusFilter === 'reclaimable') {
      items = items.filter((item) => item.reclaimable);
    } else if (
      statusFilter === 'active' ||
      statusFilter === 'expired' ||
      statusFilter === 'revoked' ||
      statusFilter === 'uploading'
    ) {
      items = items.filter((item) => item.status === statusFilter);
    }
    if (creatorFilter) {
      items = items.filter((item) => item.owner.id === creatorFilter);
    }
    if (query) {
      items = items.filter(
        (item) =>
          item.title.toLowerCase().includes(query) ||
          item.owner.email.toLowerCase().includes(query) ||
          (item.owner.name ?? '').toLowerCase().includes(query) ||
          item.files.some((file) => file.filename.toLowerCase().includes(query)),
      );
    }

    items = [...items].sort((a, b) => {
      switch (sort) {
        case 'size_asc':
          return a.totalSize - b.totalSize || b.createdAt - a.createdAt;
        case 'newest':
          return b.createdAt - a.createdAt;
        case 'oldest':
          return a.createdAt - b.createdAt;
        case 'size_desc':
        default:
          return b.totalSize - a.totalSize || b.createdAt - a.createdAt;
      }
    });

    return c.json({
      summary: {
        totalBytes,
        totalFiles,
        totalShares: rows.length,
        activeCount,
        activeBytes,
        expiredCount,
        expiredBytes,
        revokedCount,
        revokedBytes,
        uploadingCount,
        uploadingBytes,
        reclaimableCount,
        reclaimableBytes,
        byCategory,
      },
      items,
    });
  });

  app.post('/api/admin/documents/purge', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'share.revoke_any');
    const now = clock.now();
    const body = await parseJson(c, PurgeDocumentsBody);

    const shareIds = new Set<string>();
    const docsById = new Map<string, documents.Document>();

    if (body.mode === 'reclaimable') {
      const all = await documents.listAllAdmin(db);
      const targets = all.filter((row) => isReclaimable(row, effectiveStatus(row, now), now));
      const allIds = targets.flatMap((row) => row.files.map((f) => f.id));
      for (const row of targets) {
        if (row.shareId) shareIds.add(row.shareId);
      }
      const loaded = await documents.findManyByIds(db, [...new Set(allIds)]);
      for (const doc of loaded) docsById.set(doc.id, doc);
    } else {
      const loaded = await documents.findManyByIds(db, body.ids);
      for (const doc of loaded) {
        if (doc.deletedAt !== null) continue;
        const share = await documents.findShareByDocumentId(db, doc.id);
        if (share) {
          shareIds.add(share.id);
          const bundled = await documents.listAllDocumentsByShareId(db, share.id);
          for (const item of bundled) docsById.set(item.id, item);
        }
        docsById.set(doc.id, doc);
      }
    }

    const docsToDelete = [...docsById.values()];
    if (docsToDelete.length === 0) {
      return c.json({ deletedShares: 0, deletedFiles: 0, freedBytes: 0, deletedIds: [] });
    }

    await reclaimStorage(docsToDelete, user.id, now);
    await documents.deleteDocumentsAndShares(db, {
      shareIds: [...shareIds],
      documentIds: docsToDelete.map((doc) => doc.id),
    });

    const freedBytes = docsToDelete.reduce((sum, doc) => sum + doc.sizeBytes, 0);
    await recordAudit(db, {
      actorType: 'user',
      actorId: user.id,
      action: 'document.purge',
      targetType: 'document',
      targetId: docsToDelete[0]!.id,
      metadata: {
        mode: body.mode,
        deletedShares: shareIds.size,
        deletedFiles: docsToDelete.length,
        freedBytes,
      },
      ipPrefix: c.var.ipPrefix,
      at: now,
    });

    return c.json({
      deletedShares: shareIds.size,
      deletedFiles: docsToDelete.length,
      freedBytes,
      deletedIds: docsToDelete.map((doc) => doc.id),
    });
  });

  app.delete('/api/admin/documents/:id', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'share.revoke_any');
    const id = idParam(c, 'id');
    const scope = c.req.query('scope') === 'file' ? 'file' : 'bundle';
    const row = await documents.findById(db, id);
    if (!row || row.deletedAt !== null) {
      throw new AppError('not_found', 'Document not found');
    }

    const now = clock.now();
    const share = await documents.findShareByDocumentId(db, row.id);

    if (scope === 'file' && share) {
      await reclaimStorage([row], user.id, now);
      const { shareDeleted } = await documents.deleteSingleDocumentFromShare(db, share.id, row.id);
      await recordAudit(db, {
        actorType: 'user',
        actorId: user.id,
        action: 'document.delete',
        targetType: 'document',
        targetId: row.id,
        metadata: {
          scope: 'file',
          shareId: share.id,
          shareDeleted,
          deletedFiles: 1,
          freedBytes: row.sizeBytes,
          filename: row.filename,
        },
        ipPrefix: c.var.ipPrefix,
        at: now,
      });
      return c.json({
        deletedIds: [row.id],
        deletedFiles: 1,
        freedBytes: row.sizeBytes,
        shareDeleted,
      });
    }

    const bundled = share ? await documents.listAllDocumentsByShareId(db, share.id) : [];
    const docsById = new Map<string, documents.Document>();
    for (const doc of bundled) docsById.set(doc.id, doc);
    docsById.set(row.id, row);
    const docsToDelete = [...docsById.values()];

    await reclaimStorage(docsToDelete, user.id, now);
    await documents.deleteDocumentsAndShares(db, {
      shareIds: share ? [share.id] : [],
      documentIds: docsToDelete.map((doc) => doc.id),
    });

    const freedBytes = docsToDelete.reduce((sum, doc) => sum + doc.sizeBytes, 0);
    await recordAudit(db, {
      actorType: 'user',
      actorId: user.id,
      action: 'document.delete',
      targetType: 'document',
      targetId: row.id,
      metadata: {
        scope: 'bundle',
        ...(share ? { shareId: share.id } : {}),
        deletedFiles: docsToDelete.length,
        freedBytes,
      },
      ipPrefix: c.var.ipPrefix,
      at: now,
    });

    return c.json({
      deletedIds: docsToDelete.map((doc) => doc.id),
      deletedFiles: docsToDelete.length,
      freedBytes,
      shareDeleted: share !== null,
    });
  });

  return app;
}
