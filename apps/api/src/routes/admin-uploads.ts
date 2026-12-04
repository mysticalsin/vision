import {
  abortOrRemember,
  AppError,
  CompleteUploadBody,
  CreateUploadBody,
  PartUrlsBody,
  UPLOAD_PART_SIZE,
  assertCan,
  newId,
  isMissingMultipart,
  parseUploadKey,
  processingInstanceId,
  sourceFileKey,
  titleFromFilename,
  versionSourceKey,
  type Action,
} from '@vision/core';
import {
  recordAudit,
  schema,
  sourceFiles,
  uploadAborts,
  uploads,
  versions,
  videos,
  type AuditEntry,
  type UploadKind,
} from '@vision/db';
import { and, eq, isNull } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson } from '../validate.js';

const INITIAL_PRESIGN_BATCH = 32;
const PRESIGN_EXPIRY_SECONDS = 15 * 60;

type Upload = uploads.Upload;

/** An upload row with the columns every upload created here carries (the schema allows null). */
interface ActiveUpload extends Upload {
  size: number;
  partSize: number;
  r2UploadId: string;
}

const actionFor = (kind: UploadKind): Action =>
  kind === 'source' ? 'source.write' : 'video.write';

const partCountOf = (size: number, partSize: number) => Math.ceil(size / partSize);

/** Exact size of part `n`: every part but the last is a full part; the last carries the remainder. */
function expectedPartSize(upload: ActiveUpload, n: number): number {
  const count = partCountOf(upload.size, upload.partSize);
  return n < count ? upload.partSize : upload.size - (count - 1) * upload.partSize;
}

function asActive(upload: Upload): ActiveUpload {
  if (upload.size === null || upload.partSize === null || upload.r2UploadId === null) {
    throw new Error(
      `uploads: row ${upload.id} is missing its size, part size or storage upload id`,
    );
  }
  return { ...upload, size: upload.size, partSize: upload.partSize, r2UploadId: upload.r2UploadId };
}

const tooLarge = (expected: number) =>
  new AppError('payload_too_large', `Part is larger than the ${expected} bytes this part takes`);

/** The ids the first complete stored. They are the ids the key was built from. */
function replayedCompletion(
  upload: ActiveUpload,
): { videoId: string; versionId: string } | { videoId: string; sourceId: string } {
  const ids = parseUploadKey(upload.key);
  if (!ids) throw new Error(`uploads: row ${upload.id} has an unrecognised key`);
  if (ids.kind === 'source') return { videoId: ids.videoId, sourceId: ids.sourceId };
  return { videoId: ids.videoId, versionId: ids.versionId };
}

/**
 * The part body as a stream, bounded to `expected` bytes. Content-Length is required (browser Blob
 * uploads always send it; storage needs the length up front and buffering a part would risk the
 * isolate's memory limit). It is checked against the plan and the stream is counted on the way, so
 * a body that outgrows its header is cut off before the surplus is read.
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

  // Cut the stream at exactly `expected` bytes and close it, so storage accepts a part. The caller
  // sees `exceeded` and throws the whole multipart upload away: one part cannot be deleted on its own.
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
 * Admin upload API: resumable multipart uploads (8 MiB parts, up to 10 GiB).
 * Uses direct browser-to-R2 presigned URLs when `deps.directUpload` is configured, falling back to
 * streaming parts through the Worker otherwise (local dev, e2e, and environments without S3 keys).
 */
export function adminUploadRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, storage, directUpload, workflow, clock } = deps;

  /** Loads the upload named in the path and checks the actor may act on its kind. */
  async function loadUpload(c: Context<AppEnv>) {
    const user = currentUser(c);
    const found = await uploads.findById(db, idParam(c, 'id'));
    if (!found) throw new AppError('not_found', 'Upload not found');
    assertCan(user, actionFor(found.kind));
    return { user, upload: asActive(found) };
  }

  /** The video an upload attaches to must exist and not be a tombstone. */
  async function requireLiveVideo(videoId: string): Promise<void> {
    const video = await videos.findById(db, videoId);
    if (!video || video.status === 'deleted') throw new AppError('not_found', 'Video not found');
  }

  async function signBatch(
    key: string,
    r2UploadId: string,
    size: number,
    partSize: number,
    partNumbers: readonly number[],
  ): Promise<Record<string, string>> {
    if (!directUpload) throw new AppError('conflict', 'Direct R2 uploads are not configured');
    const count = partCountOf(size, partSize);
    const unique = [...new Set(partNumbers)];
    for (const n of unique) {
      if (!Number.isSafeInteger(n) || n < 1 || n > count) {
        throw new AppError('validation', `Part number must be between 1 and ${count}`);
      }
    }
    const entries = await Promise.all(
      unique.map(async (n) => {
        const contentLength = n < count ? partSize : size - (count - 1) * partSize;
        const url = await directUpload.signUploadPart({
          key,
          uploadId: r2UploadId,
          partNumber: n,
          contentLength,
          expiresInSeconds: PRESIGN_EXPIRY_SECONDS,
        });
        return [String(n), url] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  app.post('/api/admin/uploads', async (c) => {
    const user = currentUser(c);
    const body = await parseJson(c, CreateUploadBody);
    assertCan(user, body.kind === 'source' ? 'source.write' : 'video.write');
    if (body.videoId) await requireLiveVideo(body.videoId);

    const now = clock.now();
    const videoId = body.videoId ?? newId(now);
    const createsStory = body.kind === 'final' && body.videoId === undefined;
    const key =
      body.kind === 'source'
        ? sourceFileKey(videoId, newId(now), body.filename)
        : versionSourceKey(videoId, newId(now), body.filename);
    const r2UploadId = await storage.createMultipart(key, body.contentType);
    const uploadId = newId(now);
    const partCount = partCountOf(body.size, UPLOAD_PART_SIZE);
    try {
      await uploads.create(db, {
        id: uploadId,
        kind: body.kind === 'source' ? 'source' : 'video',
        key,
        r2UploadId,
        videoId: body.videoId ?? null,
        filename: body.filename,
        size: body.size,
        contentType: body.contentType,
        partSize: UPLOAD_PART_SIZE,
        createdBy: user.id,
        createdAt: now,
        synthetic: createsStory && body.synthetic,
      });
    } catch (err) {
      await storage.abortMultipart(key, r2UploadId).catch(() => undefined);
      throw err;
    }
    if (directUpload) {
      const initialCount = Math.min(partCount, INITIAL_PRESIGN_BATCH);
      const partUrls = await signBatch(
        key,
        r2UploadId,
        body.size,
        UPLOAD_PART_SIZE,
        Array.from({ length: initialCount }, (_, i) => i + 1),
      );
      return c.json(
        {
          uploadId,
          partSize: UPLOAD_PART_SIZE,
          partCount,
          directUpload: true,
          partUrls,
        },
        201,
      );
    }
    return c.json(
      {
        uploadId,
        partSize: UPLOAD_PART_SIZE,
        partCount,
      },
      201,
    );
  });

  app.post('/api/admin/uploads/:id/part-urls', async (c) => {
    const { upload } = await loadUpload(c);
    if (upload.completedAt !== null) throw new AppError('conflict', 'Upload is already completed');
    const body = await parseJson(c, PartUrlsBody);
    const partUrls = await signBatch(
      upload.key,
      upload.r2UploadId,
      upload.size,
      upload.partSize,
      body.partNumbers,
    );
    return c.json({ partUrls });
  });

  app.put('/api/admin/uploads/:id/parts/:n', async (c) => {
    const { upload } = await loadUpload(c);
    if (upload.completedAt !== null) throw new AppError('conflict', 'Upload is already completed');

    const raw = c.req.param('n') ?? '';
    const n = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    const count = partCountOf(upload.size, upload.partSize);
    if (!Number.isSafeInteger(n) || n < 1 || n > count) {
      throw new AppError('validation', `Part number must be between 1 and ${count}`);
    }
    const expected = expectedPartSize(upload, n);

    const { body, state } = boundedBody(c, expected);
    const { etag } = await storage.uploadPart(upload.key, upload.r2UploadId, n, body, {
      size: expected,
    });
    if (state.exceeded) {
      // The truncated bytes are already stored, and one part cannot be removed on its own.
      // Abort the multipart upload (that deletes them), start another, and drop every etag so
      // complete asks for the parts again instead of failing with an opaque 500.
      await storage.abortMultipart(upload.key, upload.r2UploadId).catch(() => undefined);
      const r2UploadId = await storage.createMultipart(
        upload.key,
        upload.contentType ?? 'application/octet-stream',
      );
      await db
        .update(schema.uploads)
        .set({ r2UploadId, parts: [] })
        .where(and(eq(schema.uploads.id, upload.id), isNull(schema.uploads.completedAt)));
      throw tooLarge(expected);
    }
    const recorded = await uploads.recordPart(
      db,
      upload.id,
      {
        partNumber: n,
        etag,
        size: expected,
      },
      clock.now(),
    );
    if (!recorded) throw new AppError('conflict', 'Upload is no longer open');
    return c.json({ partNumber: n, size: expected });
  });

  app.get('/api/admin/uploads/:id', async (c) => {
    const { upload } = await loadUpload(c);
    const uploadedParts = (upload.parts ?? []).map((p) => p.partNumber).sort((a, b) => a - b);
    return c.json({ uploadedParts });
  });

  app.post('/api/admin/uploads/:id/complete', async (c) => {
    const { user, upload } = await loadUpload(c);
    // The owner already finished this upload. Hand back the ids in the key. A second call must
    // not open another version or source file, and it must not start the workflow again.
    if (upload.completedAt !== null) {
      if (upload.createdBy !== user.id) {
        throw new AppError('conflict', 'Upload is already completed');
      }
      return c.json(replayedCompletion(upload));
    }

    // Direct-to-R2 uploads send client-collected ETags in the JSON body; proxy uploads send an empty body.
    let clientParts: { partNumber: number; etag: string }[] = [];
    const contentType = (c.req.header('Content-Type') ?? '').toLowerCase();
    if (directUpload && contentType.includes('application/json')) {
      const parsed = await parseJson(c, CompleteUploadBody);
      clientParts = parsed.parts ?? [];
    }

    const count = partCountOf(upload.size, upload.partSize);
    const have = new Map<number, { partNumber: number; etag: string }>();
    for (const p of clientParts) {
      if (p.partNumber >= 1 && p.partNumber <= count) {
        have.set(p.partNumber, { partNumber: p.partNumber, etag: p.etag });
      }
    }
    // Server-recorded parts take precedence over client-reported parts.
    for (const p of upload.parts ?? []) {
      have.set(p.partNumber, { partNumber: p.partNumber, etag: p.etag });
    }
    const usedClientParts = clientParts.length > 0 && (upload.parts?.length ?? 0) < count;

    const missingParts = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !have.has(n));
    if (missingParts.length > 0) {
      throw new AppError('conflict', 'Some parts have not been uploaded', { missingParts });
    }
    const parts = Array.from({ length: count }, (_, i) => {
      const part = have.get(i + 1);
      if (!part) throw new Error('unreachable: part checked above');
      return { partNumber: part.partNumber, etag: part.etag };
    });

    const ids = parseUploadKey(upload.key);
    if (!ids) throw new Error(`uploads: row ${upload.id} has an unrecognised key`);
    // The video may have been deleted since the upload began.
    if (upload.videoId) await requireLiveVideo(upload.videoId);

    // Exactly one caller gets past the claim; a failure before the done mark gives it back.
    const now = clock.now();
    if (!(await uploads.claimCompletion(db, upload.id, now))) {
      throw new AppError('conflict', 'Upload is already completed');
    }

    const audit: AuditEntry = {
      actorType: 'user',
      actorId: user.id,
      action: 'upload.complete',
      targetType: 'upload',
      targetId: upload.id,
      metadata: { size: upload.size, contentType: upload.contentType, ...ids },
      ipPrefix: c.var.ipPrefix,
      at: now,
    };
    let result: { videoId: string; versionId: string } | { videoId: string; sourceId: string };
    let startedWorkflow: { versionId: string; workflowId: string } | undefined;
    let finished = false;
    try {
      // Idempotent: when an earlier attempt already assembled the object (and then failed in the
      // database), the storage upload id is consumed, so go straight to recording it.
      let assembled = await storage.head(upload.key);
      if (assembled?.size !== upload.size) {
        try {
          await storage.completeMultipart(upload.key, upload.r2UploadId, parts);
        } catch (err) {
          // An unfinished multipart can expire in storage on its own. That is a conflict the
          // caller can act on. The storage message is not logged or returned: it can name the object.
          if (isMissingMultipart(err)) {
            throw new AppError('conflict', 'The stored upload is no longer available');
          }
          throw err;
        }
        // Direct uploads bypass the Worker's byte counter, so verify the assembled R2 object's exact size.
        if (usedClientParts) {
          assembled = await storage.head(upload.key);
          if (!assembled || assembled.size !== upload.size) {
            await storage.delete(upload.key).catch(() => undefined);
            throw new AppError(
              'validation',
              `Uploaded file size does not match the declared ${upload.size} bytes`,
            );
          }
        }
      }
      // The audit entry commits atomically with the rows, so nothing sits between commit and workflow.
      if (ids.kind === 'source') {
        await sourceFiles.create(
          db,
          {
            id: ids.sourceId,
            videoId: ids.videoId,
            key: upload.key,
            name: upload.filename,
            size: upload.size,
            contentType: upload.contentType,
            createdBy: user.id,
            createdAt: now,
          },
          audit,
        );
        result = { videoId: ids.videoId, sourceId: ids.sourceId };
      } else {
        const workflowId = processingInstanceId(ids.versionId, now);
        const source = {
          videoId: ids.videoId,
          versionId: ids.versionId,
          sourceKey: upload.key,
          sourceSize: upload.size,
          sourceName: upload.filename,
          createdBy: user.id,
          at: now,
          workflowId,
          audit,
        };
        if (upload.videoId) await videos.addVersion(db, source);
        else
          await videos.createWithFirstVersion(db, {
            ...source,
            title: titleFromFilename(upload.filename),
            synthetic: upload.synthetic,
          });
        result = { videoId: ids.videoId, versionId: ids.versionId };
        startedWorkflow = { versionId: ids.versionId, workflowId };
      }
      finished = await uploads.finishCompletion(db, upload.id, now, now);
      if (!finished) throw new AppError('conflict', 'Upload is already completed');
    } catch (err) {
      if (!finished) await uploads.releaseCompletion(db, upload.id, now);
      throw err;
    }

    if (startedWorkflow) {
      // The id is already on the version. A start failure leaves that version failed under the same id.
      try {
        await workflow.start(startedWorkflow.versionId, startedWorkflow.workflowId);
      } catch (err) {
        await versions.markFailed(
          db,
          startedWorkflow.versionId,
          'Processing could not be started',
          startedWorkflow.workflowId,
        );
        throw err;
      }
    }
    return c.json(result);
  });

  app.delete('/api/admin/uploads/:id', async (c) => {
    const { user, upload } = await loadUpload(c);
    if (upload.completedAt !== null) throw new AppError('conflict', 'Upload is already completed');
    // Delete first. The statement removes the row only while it is incomplete and not held by a
    // live claim. A refusal leaves the parts where they are.
    const now = clock.now();
    if (!(await uploads.deleteIncomplete(db, upload.id, now))) {
      throw new AppError('conflict', 'Upload is already completed');
    }
    if (upload.r2UploadId) {
      await abortOrRemember(
        {
          storage,
          memory: { remember: (row) => uploadAborts.remember(db, row) },
          log: (event, data) => console.warn(event, JSON.stringify(data)),
          now,
        },
        { key: upload.key, r2UploadId: upload.r2UploadId, ownerId: upload.createdBy },
      );
    }
    await recordAudit(db, {
      actorType: 'user',
      actorId: user.id,
      action: 'upload.abort',
      targetType: 'upload',
      targetId: upload.id,
      metadata: {
        kind: upload.kind === 'source' ? 'source' : 'final',
        size: upload.size,
        contentType: upload.contentType,
      },
      ipPrefix: c.var.ipPrefix,
      at: now,
    });
    return c.body(null, 204);
  });

  return app;
}
