import {
  abortOrRemember,
  AppError,
  CreateUploadBody,
  UPLOAD_PART_SIZE,
  assertCan,
  newId,
  isMissingMultipart,
  parseUploadKey,
  sourceFileKey,
  titleFromFilename,
  versionSourceKey,
  type Action,
} from '@vision/core';
import {
  recordAudit,
  sourceFiles,
  uploadAborts,
  uploads,
  versions,
  videos,
  type AuditEntry,
  type UploadKind,
} from '@vision/db';
import { Hono, type Context } from 'hono';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson } from '../validate.js';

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

/**
 * The part body as a stream, bounded to `expected` bytes. Content-Length is required (browser Blob
 * uploads always send it; storage needs the length up front and buffering a part would risk the
 * isolate's memory limit). It is checked against the plan and the stream is counted on the way, so
 * a body that outgrows its header is cut off.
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

  // On overflow the stream is cut at exactly `expected` bytes and closed (not errored), so storage
  // sees a well-formed part and the caller turns the flag into a 413; the surplus is never read.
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

/** Admin upload API: resumable multipart uploads through the Worker (50 MiB parts, up to 10 GiB). */
export function adminUploadRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, storage, workflow, clock } = deps;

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
    return c.json(
      {
        uploadId,
        partSize: UPLOAD_PART_SIZE,
        partCount: partCountOf(body.size, UPLOAD_PART_SIZE),
      },
      201,
    );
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
    // The body outgrew its Content-Length: what was stored is a truncated part, so it is not recorded.
    if (state.exceeded) throw tooLarge(expected);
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
    if (upload.completedAt !== null) throw new AppError('conflict', 'Upload is already completed');

    const count = partCountOf(upload.size, upload.partSize);
    const have = new Map((upload.parts ?? []).map((p) => [p.partNumber, p]));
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
    let finished = false;
    try {
      // Idempotent: when an earlier attempt already assembled the object (and then failed in the
      // database), the storage upload id is consumed, so go straight to recording it.
      const assembled = await storage.head(upload.key);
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
        const source = {
          videoId: ids.videoId,
          versionId: ids.versionId,
          sourceKey: upload.key,
          sourceSize: upload.size,
          sourceName: upload.filename,
          createdBy: user.id,
          at: now,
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
      }
      finished = await uploads.finishCompletion(db, upload.id, now, now);
      if (!finished) throw new AppError('conflict', 'Upload is already completed');
    } catch (err) {
      if (!finished) await uploads.releaseCompletion(db, upload.id, now);
      throw err;
    }

    if ('versionId' in result) {
      // Committed: from here a failure leaves the video and a clearly failed version, never a
      // version stuck in 'processing' without a workflow.
      let workflowId: string;
      try {
        workflowId = await workflow.start(result.versionId);
      } catch (err) {
        await versions.markFailed(db, result.versionId, 'Processing could not be started');
        throw err;
      }
      await versions.setWorkflowId(db, result.versionId, workflowId);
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
