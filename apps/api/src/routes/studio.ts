import {
  AppError,
  DOCUMENT_PART_SIZE,
  type AuditAction,
  decryptShareToken,
  detectFileType,
  documentExpiryAllowed,
  documentFilename,
  documentPartCount,
  documentUploadAllowed,
  EmailSchema,
  encryptShareToken,
  hasSection,
  hashPassword,
  newId,
  newShareToken,
  passwordAcceptable,
  safeFilename,
  titleFromFilename,
} from '@vision/core';
import { documents, recordAudit, shares } from '@vision/db';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv, StaffUser } from '../types.js';
import { idParam, parseJson } from '../validate.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const uploadBody = z.object({
  filename: z.string().trim().min(1).max(200),
  contentType: z.string().trim().min(1).max(200),
  byteSize: z.number().int(),
});

const shareBody = z.object({
  recipients: z.array(EmailSchema).max(50).optional(),
  expiresInDays: z.number().int().min(1).max(366),
  password: z.string().max(200).optional(),
  download: z.boolean().optional(),
  watermark: z.boolean().optional(),
});

function studioUser(c: Context<AppEnv>): StaffUser {
  const user = currentUser(c);
  if (!hasSection(user.sections, 'studio')) {
    throw new AppError('forbidden', 'Studio access required');
  }
  return user;
}

function seesAll(user: StaffUser): boolean {
  return hasSection(user.sections, 'platform.admin');
}

function expectedPartSize(byteSize: number, partSize: number, n: number): number {
  const count = documentPartCount(byteSize, partSize);
  return n < count ? partSize : byteSize - (count - 1) * partSize;
}

function boundedBody(
  c: Context<AppEnv>,
  expected: number,
): { body: ReadableStream<Uint8Array>; state: { exceeded: boolean } } {
  const header = c.req.header('Content-Length');
  if (header === undefined) {
    throw new AppError('length_required', 'Content-Length is required for a part upload');
  }
  const declared = /^\d+$/.test(header) ? Number(header) : Number.NaN;
  if (!Number.isSafeInteger(declared)) throw new AppError('validation', 'Invalid Content-Length');
  if (declared !== expected) {
    throw new AppError('validation', `Part must be exactly ${expected} bytes`);
  }
  const raw = c.req.raw.body;
  if (!raw) throw new AppError('validation', 'Part body is empty');
  const state = { exceeded: false };
  let seen = 0;
  const body = raw.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const room = expected - seen;
        if (chunk.byteLength > room) {
          state.exceeded = true;
          if (room > 0) controller.enqueue(chunk.subarray(0, room));
          controller.terminate();
          return;
        }
        seen += chunk.byteLength;
        controller.enqueue(chunk);
      },
    }),
  );
  return { body, state };
}

/** Staff document library: upload, list, and send one Vision share link. */
export function studioRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, storage, clock, config } = deps;

  const staffAudit = (
    c: Context<AppEnv>,
    action: AuditAction,
    targetId: string,
    metadata: Record<string, unknown>,
    at: number,
  ) =>
    auditFor(deps, c, {
      action,
      targetType: action.startsWith('document.') ? 'document' : 'share',
      targetId,
      metadata,
      at,
    });

  app.post('/api/studio/uploads', async (c) => {
    const user = studioUser(c);
    const body = await parseJson(c, uploadBody);
    const filename = documentFilename(body.filename);
    const fileType = filename ? detectFileType(filename, body.contentType) : null;
    if (!filename || !fileType || !documentUploadAllowed(body.byteSize)) {
      throw new AppError('validation', 'Choose a PDF, DOCX, PPTX, or XLSX up to 2 GiB');
    }
    const now = clock.now();
    const documentId = newId(now);
    const versionId = newId(now);
    const uploadId = newId(now);
    const key = `documents/${documentId}/versions/${versionId}/${safeFilename(filename)}`;
    const contentType = body.contentType.split(';')[0]?.trim() || 'application/octet-stream';
    const multipartId = await storage.createMultipart(key, contentType);
    try {
      await documents.beginUpload(db, {
        documentId,
        versionId,
        uploadId,
        ownerId: user.id,
        title: titleFromFilename(filename),
        filename,
        contentType,
        fileType,
        byteSize: body.byteSize,
        partSize: DOCUMENT_PART_SIZE,
        r2Key: key,
        multipartId,
        createdAt: now,
      });
    } catch (err) {
      await storage.abortMultipart(key, multipartId).catch(() => undefined);
      throw err;
    }
    return c.json(
      {
        uploadId,
        documentId,
        partSize: DOCUMENT_PART_SIZE,
        partCount: documentPartCount(body.byteSize),
      },
      201,
    );
  });

  app.put('/api/studio/uploads/:id/parts/:part', async (c) => {
    const user = studioUser(c);
    const upload = await documents.findUpload(db, idParam(c, 'id'));
    if (
      !upload ||
      (upload.ownerId !== user.id && !seesAll(user)) ||
      upload.status !== 'uploading'
    ) {
      throw new AppError('not_found', 'Upload not found');
    }
    const part = Number(c.req.param('part'));
    const count = documentPartCount(upload.byteSize, upload.partSize);
    if (!Number.isInteger(part) || part < 1 || part > count) {
      throw new AppError('not_found', 'Upload not found');
    }
    const expected = expectedPartSize(upload.byteSize, upload.partSize, part);
    const { body, state } = boundedBody(c, expected);
    const { etag } = await storage.uploadPart(upload.r2Key, upload.multipartId, part, body, {
      size: expected,
    });
    if (state.exceeded) throw new AppError('payload_too_large', 'Part is larger than expected');
    const next = upload.received.filter((item) => item.n !== part);
    next.push({ n: part, etag });
    await documents.savePart(db, upload.id, next);
    return c.json({ etag });
  });

  app.post('/api/studio/uploads/:id/complete', async (c) => {
    const user = studioUser(c);
    const upload = await documents.findUpload(db, idParam(c, 'id'));
    if (
      !upload ||
      (upload.ownerId !== user.id && !seesAll(user)) ||
      upload.status !== 'uploading'
    ) {
      throw new AppError('not_found', 'Upload not found');
    }
    const count = documentPartCount(upload.byteSize, upload.partSize);
    const byNumber = new Map(upload.received.map((part) => [part.n, part.etag]));
    if ([...Array(count).keys()].some((index) => !byNumber.has(index + 1))) {
      throw new AppError('validation', 'Every part has to be stored before the file is ready');
    }
    const parts = [...byNumber.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([partNumber, etag]) => ({ partNumber, etag }));
    try {
      await storage.completeMultipart(upload.r2Key, upload.multipartId, parts);
    } catch (err) {
      await documents.markFailed(db, upload);
      await storage.abortMultipart(upload.r2Key, upload.multipartId).catch(() => undefined);
      throw err;
    }
    const now = clock.now();
    await documents.markReady(db, {
      uploadId: upload.id,
      documentId: upload.documentId,
      versionId: upload.versionId,
      audit: staffAudit(
        c,
        'document.upload',
        upload.documentId,
        { byteSize: upload.byteSize },
        now,
      ),
    });
    return c.json({ documentId: upload.documentId });
  });

  app.get('/api/studio/documents', async (c) => {
    const user = studioUser(c);
    const items = await documents.listDocuments(db, seesAll(user) ? null : user.id);
    return c.json({
      documents: items.map((item) => ({
        id: item.id,
        title: item.title,
        fileType: item.fileType,
        byteSize: item.byteSize,
        filename: item.filename,
        createdAt: item.createdAt,
      })),
    });
  });

  app.get('/api/studio/documents/:id', async (c) => {
    const user = studioUser(c);
    const document = await readable(user, idParam(c, 'id'));
    const sent = await documents.sharesForDocument(db, document.id);
    return c.json({
      document: {
        id: document.id,
        title: document.title,
        fileType: document.fileType,
        byteSize: document.byteSize,
        filename: document.filename,
        createdAt: document.createdAt,
      },
      shares: sent.map((share) => ({
        id: share.id,
        expiresAt: share.expiresAt,
        revokedAt: share.revokedAt,
        watermark: share.watermark,
        download: share.downloadAllowed,
        passwordRequired: share.passwordRequired,
        createdAt: share.createdAt,
        opens: share.opens,
      })),
    });
  });

  app.delete('/api/studio/documents/:id', async (c) => {
    const user = studioUser(c);
    const document = await readable(user, idParam(c, 'id'));
    const keys = await documents.versionKeys(db, document.id);
    const now = clock.now();
    await documents.softDelete(db, {
      documentId: document.id,
      at: now,
      audit: staffAudit(c, 'document.delete', document.id, {}, now),
    });
    await Promise.all(keys.map((key) => storage.delete(key)));
    return c.body(null, 204);
  });

  app.post('/api/studio/documents/:id/shares', async (c) => {
    const user = studioUser(c);
    const document = await readable(user, idParam(c, 'id'));
    const body = await parseJson(c, shareBody);
    const now = clock.now();
    const expiresAt = now + body.expiresInDays * DAY_MS;
    if (!documentExpiryAllowed(expiresAt, now)) {
      throw new AppError('validation', 'Expiry must be between 1 and 366 days');
    }
    const password = body.password?.trim() ?? '';
    if (password !== '' && !passwordAcceptable(password)) {
      throw new AppError('validation', 'Password must be 8 to 200 characters');
    }
    const recipients = [...new Set(body.recipients ?? [])];
    const { token, tokenHash } = await newShareToken();
    const download = body.download ?? false;
    const watermark = body.watermark ?? false;
    const id = await documents.createDocumentShare(db, {
      tokenHash,
      tokenEnc: await encryptShareToken(config.secrets.shareLinkKey, token),
      createdBy: user.id,
      title: document.title,
      documentId: document.id,
      versionId: document.versionId,
      expiresAt,
      watermark,
      downloadAllowed: download,
      passwordHash: password === '' ? null : await hashPassword(password),
      recipients,
      createdAt: now,
      audit: staffAudit(
        c,
        'share.create',
        '',
        {
          documentId: document.id,
          recipientCount: recipients.length,
          expiresAt,
          download,
          watermark,
        },
        now,
      ),
    });
    return c.json({ id, url: `${config.appOrigin}/s/${token}`, expiresAt }, 201);
  });

  app.get('/api/studio/shares/:id/link', async (c) => {
    const user = studioUser(c);
    const share = await ownedShare(user, idParam(c, 'id'));
    if (!share.tokenEnc) throw new AppError('not_found', 'Not found');
    const token = await decryptShareToken(config.secrets.shareLinkKey, share.tokenEnc);
    if (!token) throw new AppError('not_found', 'Not found');
    const now = clock.now();
    await recordAudit(
      db,
      staffAudit(c, 'share.link_view', share.id, { documentId: share.documentId }, now),
    );
    return c.json({ url: `${config.appOrigin}/s/${token}` });
  });

  app.post('/api/studio/shares/:id/revoke', async (c) => {
    const user = studioUser(c);
    const share = await ownedShare(user, idParam(c, 'id'));
    const now = clock.now();
    await shares.revoke(db, {
      shareId: share.id,
      at: now,
      audit: staffAudit(c, 'share.revoke', share.id, { documentId: share.documentId }, now),
    });
    return c.json({ revoked: true });
  });

  async function readable(user: StaffUser, id: string) {
    const document = await documents.findDocument(db, id);
    if (!document || (document.ownerId !== user.id && !seesAll(user))) {
      throw new AppError('not_found', 'Not found');
    }
    return document;
  }

  async function ownedShare(user: StaffUser, id: string) {
    const share = await documents.findOwnedShare(db, id);
    if (!share || (share.createdBy !== user.id && !seesAll(user))) {
      throw new AppError('not_found', 'Not found');
    }
    return share;
  }

  return app;
}
