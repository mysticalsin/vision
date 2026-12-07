import {
  AppError,
  CompleteUploadBody,
  PartUrlsBody,
  PatchDocumentAccessBody,
  UPLOAD_PART_SIZE,
  abortOrRemember,
  assertCan,
  can,
  createDocumentBodySchema,
  decryptShareToken,
  documentObjectKey,
  documentPartCount,
  documentPartLength,
  encryptShareToken,
  isMissingMultipart,
  newId,
  newShareToken,
  resolveDocumentType,
  resolveExpiry,
  shareState,
  titleFromFilename,
} from '@vision/core';
import { documents, isUniqueViolation, recordAudit, schema, uploadAborts } from '@vision/db';
import { and, eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import type { AppDeps } from '../deps.js';
import { currentUser, requireUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson } from '../validate.js';
import {
  inspectDocument,
  readDocumentMagicHeader,
  serveDocumentFile,
} from './document-delivery.js';

const INITIAL_PRESIGN_BATCH = 32;
const PRESIGN_EXPIRY_SECONDS = 15 * 60;

type DocumentRow = documents.Document;

interface OpenDocument extends DocumentRow {
  r2UploadId: string;
}

const tooLarge = (expected: number) =>
  new AppError('payload_too_large', `Part is larger than the ${expected} bytes this part takes`);

function asOpen(row: DocumentRow): OpenDocument {
  if (row.status !== 'uploading' || row.r2UploadId === null) {
    throw new AppError('conflict', 'Upload is already completed');
  }
  return { ...row, r2UploadId: row.r2UploadId };
}

/**
 * The part body as a stream, bounded to `expected` bytes. Content-Length is required.
 * A body that outgrows its header is cut off; the caller throws the multipart upload away.
 */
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
  if (declared > expected) throw tooLarge(expected);
  if (declared < expected) {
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

/**
 * Staff document shares. Upload is resumable multipart into the same R2 bucket as video,
 * in 8 MiB parts, up to 3 GiB. The Worker never accepts the whole file as one body.
 * Direct browser-to-R2 URLs are used when the S3 signing secrets are set; otherwise parts
 * stream through the Worker one at a time.
 */
export function documentRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, storage, directUpload, clock, config } = deps;

  app.use('/api/documents', requireUser);
  app.use('/api/documents/*', requireUser);

  async function loadOwned(c: Context<AppEnv>, id: string) {
    const user = currentUser(c);
    const row = await documents.findById(db, id);
    if (!row || row.deletedAt !== null) throw new AppError('not_found', 'Document not found');
    const own = row.createdBy === user.id;
    if (!can(user, own ? 'share.read_own' : 'share.read_all')) {
      throw new AppError('not_found', 'Document not found');
    }
    return { user, row, own };
  }

  async function loadChangeable(c: Context<AppEnv>, id: string) {
    const loaded = await loadOwned(c, id);
    if (!can(loaded.user, loaded.own ? 'share.revoke_own' : 'share.revoke_any')) {
      throw new AppError('not_found', 'Document not found');
    }
    return loaded;
  }

  async function shareUrl(tokenEnc: string | null): Promise<string | null> {
    if (!tokenEnc) return null;
    const token = await decryptShareToken(config.secrets.shareLinkKey, tokenEnc);
    return token ? `${config.appOrigin}/files/${token}` : null;
  }

  async function signBatch(
    key: string,
    uploadId: string,
    size: number,
    partSize: number,
    partNumbers: readonly number[],
  ): Promise<Record<string, string>> {
    if (!directUpload) throw new AppError('conflict', 'Direct R2 uploads are not configured');
    const count = documentPartCount(size, partSize);
    const unique = [...new Set(partNumbers)];
    for (const n of unique) {
      if (!Number.isSafeInteger(n) || n < 1 || n > count) {
        throw new AppError('validation', `Part number must be between 1 and ${count}`);
      }
    }
    const entries = await Promise.all(
      unique.map(async (n) => {
        const url = await directUpload.signUploadPart({
          key,
          uploadId,
          partNumber: n,
          contentLength: documentPartLength(size, n, partSize),
          expiresInSeconds: PRESIGN_EXPIRY_SECONDS,
        });
        return [String(n), url] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  async function present(row: DocumentRow) {
    const [share, headBytes] = await Promise.all([
      documents.findShareByDocumentId(db, row.id),
      row.status === 'ready'
        ? readDocumentMagicHeader(storage, row.r2Key, row.sizeBytes)
        : Promise.resolve(null),
    ]);
    const url = await shareUrl(share?.tokenEnc ?? null);
    const viewers = share ? await documents.listViewers(db, share.id) : [];
    const inspection = inspectDocument(row.filename, row.contentType, row.sizeBytes, headBytes);
    return {
      id: row.id,
      title: row.title,
      filename: row.filename,
      contentType: row.contentType,
      size: row.sizeBytes,
      status: row.status,
      partSize: row.partSize,
      partCount: documentPartCount(row.sizeBytes, row.partSize),
      uploadedParts: (row.parts ?? []).map((part) => part.partNumber).sort((a, b) => a - b),
      directUpload: directUpload !== undefined,
      createdAt: row.createdAt,
      message: share?.message ?? row.message,
      share: share
        ? {
            id: share.id,
            url,
            accessMode: share.accessMode,
            expiresAt: share.expiresAt,
            revokedAt: share.revokedAt,
            status: shareState(share, clock.now()),
          }
        : null,
      viewers,
      ...inspection,
    };
  }

  app.get('/api/documents', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'share.read_own');
    const rows = await documents.listOwned(db, user.id);
    const items = await Promise.all(
      rows.map(async (row) => {
        const inspection = inspectDocument(row.filename, row.contentType, row.sizeBytes);
        return {
          id: row.id,
          title: row.title,
          filename: row.filename,
          contentType: row.contentType,
          size: row.sizeBytes,
          createdAt: row.createdAt,
          shareId: row.shareId,
          accessMode: row.accessMode,
          expiresAt: row.expiresAt,
          revokedAt: row.revokedAt,
          status: shareState({ expiresAt: row.expiresAt, revokedAt: row.revokedAt }, clock.now()),
          url: await shareUrl(row.tokenEnc),
          ...inspection,
        };
      }),
    );
    return c.json({ items });
  });

  app.post('/api/documents', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'share.create');
    const now = clock.now();
    const body = await parseJson(c, createDocumentBodySchema(now));
    const resolved = resolveDocumentType(body.filename, body.contentType);
    if (!resolved) {
      throw new AppError('validation', 'Provide a valid filename and matching content type');
    }
    const id = newId(now);
    const key = documentObjectKey(id, body.filename);
    const r2UploadId = await storage.createMultipart(key, resolved.contentType);
    const title = body.title?.trim() || titleFromFilename(body.filename);
    const message = body.message?.trim() ? body.message.trim() : null;
    try {
      await documents.create(db, {
        id,
        createdBy: user.id,
        title,
        filename: body.filename,
        contentType: resolved.contentType,
        sizeBytes: body.size,
        r2Key: key,
        r2UploadId,
        partSize: UPLOAD_PART_SIZE,
        accessMode: body.access,
        expiresAt: resolveExpiry(body.expiry, now),
        message,
        createdAt: now,
      });
    } catch (err) {
      await storage.abortMultipart(key, r2UploadId).catch(() => undefined);
      throw err;
    }
    await recordAudit(db, {
      actorType: 'user',
      actorId: user.id,
      action: 'document.create',
      targetType: 'document',
      targetId: id,
      metadata: { size: body.size, contentType: resolved.contentType, access: body.access },
      ipPrefix: c.var.ipPrefix,
      at: now,
    });
    const partCount = documentPartCount(body.size, UPLOAD_PART_SIZE);
    const partUrls = directUpload
      ? await signBatch(
          key,
          r2UploadId,
          body.size,
          UPLOAD_PART_SIZE,
          Array.from({ length: Math.min(INITIAL_PRESIGN_BATCH, partCount) }, (_, i) => i + 1),
        )
      : undefined;
    return c.json(
      {
        documentId: id,
        partSize: UPLOAD_PART_SIZE,
        partCount,
        directUpload: directUpload !== undefined,
        ...(partUrls ? { partUrls } : {}),
      },
      201,
    );
  });

  app.get('/api/documents/:id', async (c) => {
    const { row } = await loadOwned(c, idParam(c, 'id'));
    return c.json(await present(row));
  });

  app.get('/api/documents/:id/file', async (c) => {
    const { row } = await loadOwned(c, idParam(c, 'id'));
    if (row.status !== 'ready') throw new AppError('not_found', 'Document is not ready yet');
    return serveDocumentFile(c, storage, row);
  });

  app.post('/api/documents/:id/part-urls', async (c) => {
    const { row } = await loadChangeable(c, idParam(c, 'id'));
    const upload = asOpen(row);
    const body = await parseJson(c, PartUrlsBody);
    const partUrls = await signBatch(
      upload.r2Key,
      upload.r2UploadId,
      upload.sizeBytes,
      upload.partSize,
      body.partNumbers,
    );
    return c.json({ partUrls });
  });

  app.put('/api/documents/:id/parts/:n', async (c) => {
    const { row } = await loadChangeable(c, idParam(c, 'id'));
    const upload = asOpen(row);
    const raw = c.req.param('n') ?? '';
    const n = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    const count = documentPartCount(upload.sizeBytes, upload.partSize);
    if (!Number.isSafeInteger(n) || n < 1 || n > count) {
      throw new AppError('validation', `Part number must be between 1 and ${count}`);
    }
    const expected = documentPartLength(upload.sizeBytes, n, upload.partSize);
    const { body, state } = boundedBody(c, expected);
    const { etag } = await storage.uploadPart(upload.r2Key, upload.r2UploadId, n, body, {
      size: expected,
    });
    if (state.exceeded) {
      await storage.abortMultipart(upload.r2Key, upload.r2UploadId).catch(() => undefined);
      const r2UploadId = await storage.createMultipart(upload.r2Key, upload.contentType);
      await db
        .update(schema.documents)
        .set({ r2UploadId, parts: [] })
        .where(and(eq(schema.documents.id, upload.id), eq(schema.documents.status, 'uploading')));
      throw tooLarge(expected);
    }
    const recorded = await documents.recordPart(
      db,
      upload.id,
      { partNumber: n, etag, size: expected },
      clock.now(),
    );
    if (!recorded) throw new AppError('conflict', 'Upload is no longer open');
    return c.json({ partNumber: n, size: expected, etag });
  });

  app.post('/api/documents/:id/complete', async (c) => {
    const { user, row } = await loadChangeable(c, idParam(c, 'id'));
    if (row.status === 'ready') return c.json(await present(row));
    if (row.status !== 'uploading' || row.r2UploadId === null) {
      throw new AppError('conflict', 'Upload is already completed');
    }
    const upload = asOpen(row);

    let clientParts: { partNumber: number; etag: string }[] = [];
    const contentType = (c.req.header('Content-Type') ?? '').toLowerCase();
    if (directUpload && contentType.includes('application/json')) {
      const parsed = await parseJson(c, CompleteUploadBody);
      clientParts = parsed.parts ?? [];
    }

    const count = documentPartCount(upload.sizeBytes, upload.partSize);
    const have = new Map<number, { partNumber: number; etag: string }>();
    for (const part of clientParts) {
      if (part.partNumber >= 1 && part.partNumber <= count) have.set(part.partNumber, part);
    }
    for (const part of upload.parts ?? []) {
      have.set(part.partNumber, { partNumber: part.partNumber, etag: part.etag });
    }
    const usedClientParts = clientParts.length > 0 && (upload.parts?.length ?? 0) < count;
    const missingParts = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !have.has(n));
    if (missingParts.length > 0) {
      throw new AppError('conflict', 'Some parts have not been uploaded', { missingParts });
    }
    const parts = Array.from({ length: count }, (_, i) => {
      const part = have.get(i + 1);
      if (!part) throw new Error('unreachable: part checked above');
      return part;
    });

    const now = clock.now();
    if (!(await documents.claimCompletion(db, upload.id, now))) {
      const again = await documents.findById(db, upload.id);
      if (again?.status === 'ready') return c.json(await present(again));
      throw new AppError('conflict', 'Upload is already completed');
    }

    let finished = false;
    try {
      let assembled = await storage.head(upload.r2Key);
      if (assembled?.size !== upload.sizeBytes) {
        try {
          await storage.completeMultipart(upload.r2Key, upload.r2UploadId, parts);
        } catch (err) {
          if (isMissingMultipart(err)) {
            throw new AppError('conflict', 'The stored upload is no longer available');
          }
          throw err;
        }
        if (usedClientParts) {
          assembled = await storage.head(upload.r2Key);
          if (!assembled || assembled.size !== upload.sizeBytes) {
            await storage.delete(upload.r2Key).catch(() => undefined);
            throw new AppError(
              'validation',
              `Uploaded file size does not match the declared ${upload.sizeBytes} bytes`,
            );
          }
        }
      }

      let share = await documents.findShareByDocumentId(db, upload.id);
      if (!share) {
        const { token, tokenHash } = await newShareToken();
        const tokenEnc = await encryptShareToken(config.secrets.shareLinkKey, token);
        try {
          await documents.insertShare(db, {
            id: newId(now),
            documentId: upload.id,
            createdBy: user.id,
            tokenHash,
            tokenEnc,
            accessMode: upload.accessMode,
            expiresAt: upload.expiresAt,
            message: upload.message,
            createdAt: now,
          });
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
        }
        share = await documents.findShareByDocumentId(db, upload.id);
        if (!share) throw new Error('document share was not stored');
      }

      finished = await documents.markReady(db, upload.id, now, now);
      if (!finished) {
        const again = await documents.findById(db, upload.id);
        if (again?.status === 'ready') return c.json(await present(again));
        throw new AppError('conflict', 'Upload is already completed');
      }
      await recordAudit(db, {
        actorType: 'user',
        actorId: user.id,
        action: 'document.complete',
        targetType: 'document',
        targetId: upload.id,
        metadata: {
          size: upload.sizeBytes,
          contentType: upload.contentType,
          access: share.accessMode,
          shareId: share.id,
        },
        ipPrefix: c.var.ipPrefix,
        at: now,
      });
      const ready = await documents.findById(db, upload.id);
      if (!ready) throw new Error('document disappeared after completion');
      return c.json(await present(ready));
    } catch (err) {
      if (!finished) await documents.releaseCompletion(db, upload.id, now);
      throw err;
    }
  });

  app.patch('/api/documents/:id', async (c) => {
    const { user, row } = await loadChangeable(c, idParam(c, 'id'));
    const share = await documents.findShareByDocumentId(db, row.id);
    if (!share || row.status !== 'ready')
      throw new AppError('conflict', 'The file is not shared yet');
    if (share.revokedAt !== null)
      throw new AppError('conflict', 'This document link has been revoked');
    const body = await parseJson(c, PatchDocumentAccessBody);
    if (body.access === share.accessMode) {
      return c.json({ id: share.id, accessMode: share.accessMode });
    }
    const now = clock.now();
    if (!(await documents.setAccess(db, share.id, body.access))) {
      throw new AppError('conflict', 'This document link has been revoked');
    }
    await recordAudit(db, {
      actorType: 'user',
      actorId: user.id,
      action: 'document.access',
      targetType: 'document_share',
      targetId: share.id,
      metadata: { from: share.accessMode, to: body.access, documentId: row.id },
      ipPrefix: c.var.ipPrefix,
      at: now,
    });
    return c.json({ id: share.id, accessMode: body.access });
  });

  app.post('/api/documents/:id/revoke', async (c) => {
    const { user, row } = await loadChangeable(c, idParam(c, 'id'));
    const share = await documents.findShareByDocumentId(db, row.id);
    if (!share) throw new AppError('not_found', 'Document not found');
    if (share.revokedAt !== null) return c.json({ id: share.id, revokedAt: share.revokedAt });
    const now = clock.now();
    if (!(await documents.revoke(db, share.id, now))) {
      const again = await documents.findShareById(db, share.id);
      if (again?.revokedAt) return c.json({ id: again.id, revokedAt: again.revokedAt });
      throw new AppError('conflict', 'This document link has been revoked');
    }
    await recordAudit(db, {
      actorType: 'user',
      actorId: user.id,
      action: 'document.revoke',
      targetType: 'document_share',
      targetId: share.id,
      metadata: { documentId: row.id },
      ipPrefix: c.var.ipPrefix,
      at: now,
    });
    return c.json({ id: share.id, revokedAt: now });
  });

  app.delete('/api/documents/:id', async (c) => {
    const { user, row } = await loadChangeable(c, idParam(c, 'id'));
    if (row.status !== 'uploading' || row.r2UploadId === null) {
      throw new AppError('conflict', 'Upload is already completed');
    }
    const now = clock.now();
    if (!(await documents.deleteIncomplete(db, row.id, now))) {
      throw new AppError('conflict', 'Upload is already completed');
    }
    await abortOrRemember(
      {
        storage,
        memory: { remember: (remembered) => uploadAborts.remember(db, remembered) },
        log: (event, data) => console.warn(event, JSON.stringify(data)),
        now,
      },
      { key: row.r2Key, r2UploadId: row.r2UploadId, ownerId: user.id },
    );
    return c.body(null, 204);
  });

  return app;
}
