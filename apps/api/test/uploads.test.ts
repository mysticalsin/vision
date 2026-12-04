import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  newId,
  runRetention,
  UPLOAD_ABORT_MAX_AGE_MS,
  UPLOAD_ABORT_MAX_ATTEMPTS,
  UPLOAD_PART_SIZE,
  MAX_UPLOAD_BYTES,
  type Workflow,
} from '@vision/core';
import { createDb, createRetentionStore, uploads, versions, videos } from '@vision/db';
import { csrfHeaders, ORIGIN, recordingWorkflow, signedIn, testApp, testDeps } from './helpers.js';

const PART = UPLOAD_PART_SIZE;
const START = 1_700_000_000_000;
const enc = new TextEncoder();

const db = createDb(env.DB);
type App = ReturnType<typeof testApp>;

beforeEach(async () => {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await env.DB.batch(
    [
      'audit_log',
      'source_files',
      'upload_aborts',
      'uploads',
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

afterEach(() => vi.restoreAllMocks());

// ------------------------------------------------------------------ helpers

async function setup(overrides: Parameters<typeof testDeps>[0] = {}) {
  const workflow = recordingWorkflow();
  const deps = testDeps({ workflow, ...overrides });
  const app = testApp(deps);
  const admin = await signedIn(deps, 'admin');
  const member = await signedIn(deps, 'member');
  return { app, deps, workflow, admin, member };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function call(
  app: App,
  method: string,
  path: string,
  opts: { cookie?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {},
) {
  return app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(method === 'GET' ? {} : csrfHeaders),
      ...(opts.json === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...opts.headers,
    },
    ...(opts.json === undefined
      ? opts.body === undefined
        ? {}
        : { body: opts.body }
      : { body: JSON.stringify(opts.json) }),
  });
}

const finalBody = (over: Record<string, unknown> = {}) => ({
  kind: 'final',
  filename: 'Talk to Data.mp4',
  size: 11,
  contentType: 'video/mp4',
  ...over,
});

async function create(ctx: Ctx, body: Record<string, unknown> = finalBody()) {
  const res = await call(ctx.app, 'POST', '/api/admin/uploads', {
    cookie: ctx.admin.cookie,
    json: body,
  });
  const json = (await res.clone().json()) as {
    uploadId: string;
    partSize: number;
    partCount: number;
  };
  return { res, ...json };
}

function putPart(
  ctx: Ctx,
  uploadId: string,
  n: number | string,
  body: Uint8Array | string,
  headers: Record<string, string> = {},
) {
  const bytes = typeof body === 'string' ? enc.encode(body) : body;
  return call(ctx.app, 'PUT', `/api/admin/uploads/${uploadId}/parts/${n}`, {
    cookie: ctx.admin.cookie,
    body: bytes,
    headers: { 'Content-Length': String(bytes.byteLength), ...headers },
  });
}

const complete = (ctx: Ctx, uploadId: string) =>
  call(ctx.app, 'POST', `/api/admin/uploads/${uploadId}/complete`, { cookie: ctx.admin.cookie });

async function seedVideo(ctx: Ctx, status: 'published' | 'deleted' | 'processing' = 'processing') {
  const videoId = newId(START);
  const versionId = newId(START);
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: 'Existing',
    sourceKey: 'k',
    sourceSize: 1,
    sourceName: 'e.mp4',
    createdBy: ctx.admin.user.id,
    at: START,
  });
  if (status !== 'processing') {
    await env.DB.prepare(
      `UPDATE videos SET status = ?, published_version_id = ?, published_at = ? WHERE id = ?`,
    )
      .bind(status, status === 'published' ? versionId : null, START, videoId)
      .run();
  }
  return { videoId, versionId };
}

const uploadRow = (id: string) =>
  env.DB.prepare('SELECT * FROM uploads WHERE id = ?').bind(id).first<Record<string, unknown>>();
const audits = async (action: string) =>
  (
    await env.DB.prepare('SELECT * FROM audit_log WHERE action = ?')
      .bind(action)
      .all<Record<string, unknown>>()
  ).results;

async function bodyText(res: Response) {
  return new Response(res.body).text();
}

// ------------------------------------------------------------------ access control

describe('access control', () => {
  const routes: [string, string][] = [
    ['POST', '/api/admin/uploads'],
    ['PUT', '/api/admin/uploads/ID/parts/1'],
    ['GET', '/api/admin/uploads/ID'],
    ['POST', '/api/admin/uploads/ID/complete'],
    ['DELETE', '/api/admin/uploads/ID'],
    ['GET', '/api/admin/sources/ID/download'],
  ];

  it.each(routes)('%s %s is 403 for a member and 401 when signed out', async (method, path) => {
    const ctx = await setup();
    const real = await create(ctx);
    const url = path.replace('ID', real.uploadId);
    const opts = method === 'POST' && path.endsWith('uploads') ? { json: finalBody() } : {};
    expect((await call(ctx.app, method, url, { ...opts, cookie: ctx.member.cookie })).status).toBe(
      403,
    );
    expect((await call(ctx.app, method, url, opts)).status).toBe(401);
    // and nothing happened as a side effect
    expect((await uploads.findById(db, real.uploadId))?.parts).toEqual([]);
  });
});

// ------------------------------------------------------------------ create

describe('POST /api/admin/uploads', () => {
  it('starts a final-cut upload and stores it under the version key', async () => {
    const ctx = await setup();
    const { res, uploadId, partSize, partCount } = await create(ctx);
    expect(res.status).toBe(201);
    expect(partSize).toBe(8_388_608);
    expect(partCount).toBe(1);
    const row = await uploadRow(uploadId);
    expect(row).toMatchObject({
      kind: 'video',
      filename: 'Talk to Data.mp4',
      size: 11,
      content_type: 'video/mp4',
      part_size: PART,
      created_by: ctx.admin.user.id,
      video_id: null,
      completed_at: null,
    });
    expect(row?.['key']).toMatch(
      /^videos\/[0-9A-Z]{26}\/versions\/[0-9A-Z]{26}\/source\/Talk-to-Data\.mp4$/,
    );
    expect(row?.['r2_upload_id']).toBeTruthy();
  });

  it('counts parts: 8 MiB per part, the last one may be shorter', async () => {
    const ctx = await setup();
    expect((await create(ctx, finalBody({ size: PART }))).partCount).toBe(1);
    expect((await create(ctx, finalBody({ size: PART + 1 }))).partCount).toBe(2);
    expect((await create(ctx, finalBody({ size: MAX_UPLOAD_BYTES }))).partCount).toBe(1280);
  });

  it('returns presigned R2 part URLs, allows batch /part-urls, and completes with client ETags', async () => {
    const signed: { key: string; partNumber: number; contentLength: number }[] = [];
    const directUpload = {
      origin: 'https://acc123.eu.r2.cloudflarestorage.com',
      async signUploadPart(input: {
        key: string;
        uploadId: string;
        partNumber: number;
        contentLength: number;
        expiresInSeconds: number;
      }) {
        signed.push({
          key: input.key,
          partNumber: input.partNumber,
          contentLength: input.contentLength,
        });
        return `${directUpload.origin}/vision-media/${input.key}?partNumber=${input.partNumber}&uploadId=${encodeURIComponent(input.uploadId)}`;
      },
    };
    const ctx = await setup({ directUpload });
    const createRes = await call(ctx.app, 'POST', '/api/admin/uploads', {
      cookie: ctx.admin.cookie,
      json: finalBody({ size: 11 }),
    });
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get('Content-Security-Policy')).toContain(
      `connect-src 'self' ${directUpload.origin}`,
    );
    const created = (await createRes.json()) as {
      uploadId: string;
      directUpload: boolean;
      partUrls: Record<string, string>;
    };
    expect(created.directUpload).toBe(true);
    expect(created.partUrls['1']).toContain('partNumber=1');
    expect(signed[0]).toMatchObject({ partNumber: 1, contentLength: 11 });

    // Public routes never widen CSP connect-src even when directUpload is enabled.
    const pub = await call(ctx.app, 'GET', '/api/public/meta');
    expect(pub.headers.get('Content-Security-Policy')).toContain("connect-src 'self';");

    // Batch presign endpoint returns signed URLs and enforces admin-only access.
    const batchRes = await call(
      ctx.app,
      'POST',
      `/api/admin/uploads/${created.uploadId}/part-urls`,
      {
        cookie: ctx.admin.cookie,
        json: { partNumbers: [1] },
      },
    );
    expect(batchRes.status).toBe(200);
    expect(
      ((await batchRes.json()) as { partUrls: Record<string, string> }).partUrls['1'],
    ).toContain('partNumber=1');
    const memberBatch = await call(
      ctx.app,
      'POST',
      `/api/admin/uploads/${created.uploadId}/part-urls`,
      { cookie: ctx.member.cookie, json: { partNumbers: [1] } },
    );
    expect(memberBatch.status).toBe(403);

    // Simulate direct-to-R2 part upload into the bucket and complete with client-supplied ETag.
    const row = (await uploads.findById(db, created.uploadId))!;
    const { etag } = await ctx.deps.storage.uploadPart(
      row.key,
      row.r2UploadId!,
      1,
      enc.encode('0123456789a'),
      { size: 11 },
    );
    const doneRes = await call(ctx.app, 'POST', `/api/admin/uploads/${created.uploadId}/complete`, {
      cookie: ctx.admin.cookie,
      json: { parts: [{ partNumber: 1, etag }] },
    });
    expect(doneRes.status).toBe(200);
    expect(ctx.workflow.started).toHaveLength(1);
  });

  it('rejects and deletes a direct upload whose assembled size mismatches the declared size', async () => {
    const directUpload = {
      origin: 'https://acc123.eu.r2.cloudflarestorage.com',
      signUploadPart: async () => 'https://acc123.eu.r2.cloudflarestorage.com/signed',
    };
    const ctx = await setup({ directUpload });
    const { uploadId } = await create(ctx, finalBody({ size: 20 }));
    const row = (await uploads.findById(db, uploadId))!;
    const { etag } = await ctx.deps.storage.uploadPart(
      row.key,
      row.r2UploadId!,
      1,
      enc.encode('short'),
      { size: 5 },
    );
    const doneRes = await call(ctx.app, 'POST', `/api/admin/uploads/${uploadId}/complete`, {
      cookie: ctx.admin.cookie,
      json: { parts: [{ partNumber: 1, etag }] },
    });
    expect(doneRes.status).toBe(400);
    expect(await ctx.deps.storage.head(row.key)).toBeNull();
    expect(ctx.workflow.started).toHaveLength(0);
  });

  it('rejects a file over 10 GiB, an empty file and a fractional size with 400', async () => {
    const ctx = await setup();
    for (const size of [MAX_UPLOAD_BYTES + 1, 0, 1.5]) {
      const { res } = await create(ctx, finalBody({ size }));
      expect(res.status, String(size)).toBe(400);
    }
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM uploads').first<{ n: number }>())?.n,
    ).toBe(0);
  });

  it('rejects a disallowed content type for a final cut but not for a source file', async () => {
    const ctx = await setup();
    const { res } = await create(ctx, finalBody({ contentType: 'application/pdf' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'validation' } });

    const { videoId } = await seedVideo(ctx);
    const src = await create(ctx, {
      kind: 'source',
      filename: 'raw.braw',
      size: 5,
      contentType: 'application/zip',
      videoId,
    });
    expect(src.res.status).toBe(201);
    expect(await uploadRow(src.uploadId)).toMatchObject({
      kind: 'source',
      video_id: videoId,
      content_type: 'application/zip',
    });
  });

  it('accepts every allowed final-cut type', async () => {
    const ctx = await setup();
    for (const contentType of ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska']) {
      expect((await create(ctx, finalBody({ contentType }))).res.status, contentType).toBe(201);
    }
  });

  it('requires an existing, non-deleted video for a source file or a replacement', async () => {
    const ctx = await setup();
    const deleted = await seedVideo(ctx, 'deleted');
    const source = (videoId?: string) => ({
      kind: 'source',
      filename: 'raw.zip',
      size: 5,
      contentType: 'application/zip',
      ...(videoId ? { videoId } : {}),
    });
    expect((await create(ctx, source())).res.status).toBe(400);
    expect((await create(ctx, source(newId(START)))).res.status).toBe(404);
    expect((await create(ctx, source(deleted.videoId))).res.status).toBe(404);
    expect((await create(ctx, finalBody({ videoId: newId(START) }))).res.status).toBe(404);
    expect((await create(ctx, finalBody({ videoId: deleted.videoId }))).res.status).toBe(404);
  });

  it('answers malformed JSON with 400', async () => {
    const ctx = await setup();
    const res = await call(ctx.app, 'POST', '/api/admin/uploads', {
      cookie: ctx.admin.cookie,
      body: '{nope',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(400);
  });

  it('discards the storage upload when the row cannot be saved', async () => {
    const ctx = await setup();
    const abort = vi.spyOn(ctx.deps.storage, 'abortMultipart');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.DB.prepare('DROP TRIGGER IF EXISTS no_uploads').run();
    await env.DB.prepare(
      `CREATE TRIGGER no_uploads BEFORE INSERT ON uploads BEGIN SELECT RAISE(ABORT, 'nope'); END`,
    ).run();
    try {
      const { res } = await create(ctx);
      expect(res.status).toBe(500);
      expect(abort).toHaveBeenCalledTimes(1);
    } finally {
      await env.DB.prepare('DROP TRIGGER no_uploads').run();
    }
  });
});

// ------------------------------------------------------------------ parts

describe('PUT /api/admin/uploads/:id/parts/:n', () => {
  it('stores a part and records it', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    const res = await putPart(ctx, uploadId, 1, 'hello world');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ partNumber: 1, size: 11 });
    expect((await uploads.findById(db, uploadId))?.parts).toEqual([
      { partNumber: 1, etag: expect.any(String), size: 11 },
    ]);
  });

  it('requires Content-Length: a chunked part is 411 and nothing is stored', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        sent += 1;
        c.enqueue(enc.encode('0123456789'));
        if (sent > 1000) c.close();
      },
    });
    const res = await call(ctx.app, 'PUT', `/api/admin/uploads/${uploadId}/parts/1`, {
      cookie: ctx.admin.cookie,
      body: stream,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    expect(res.status).toBe(411);
    expect(await res.json()).toMatchObject({ error: { code: 'length_required' } });
    expect(sent).toBeLessThan(1000); // the body was never buffered
    expect((await uploads.findById(db, uploadId))?.parts).toEqual([]);
  });

  it('rejects a part larger than the part size with 413, without reading it', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx, finalBody({ size: PART + 10 }));
    const res = await putPart(ctx, uploadId, 1, 'tiny', { 'Content-Length': String(PART + 1) });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: 'payload_too_large' } });
    expect((await uploads.findById(db, uploadId))?.parts).toEqual([]);
  });

  it('rejects a streamed body that outgrows the part, whatever Content-Length says', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx); // 11-byte upload
    const res = await call(ctx.app, 'PUT', `/api/admin/uploads/${uploadId}/parts/1`, {
      cookie: ctx.admin.cookie,
      body: enc.encode('this is much longer than eleven bytes'),
      headers: { 'Content-Length': '11' },
    });
    expect(res.status).toBe(413);
    expect((await uploads.findById(db, uploadId))?.parts).toEqual([]);
  });

  it('rejects a part whose size does not match the plan with 400', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx); // exactly 11 bytes expected
    for (const body of ['short', '']) {
      const res = await putPart(ctx, uploadId, 1, body);
      expect(res.status, body).toBe(400);
    }
    expect((await uploads.findById(db, uploadId))?.parts).toEqual([]);
  });

  it('rejects part numbers outside 1..partCount', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    for (const n of [0, 2, -1, 'abc', '1.5']) {
      expect((await putPart(ctx, uploadId, n, 'hello world')).status, String(n)).toBe(400);
    }
  });

  it('is 404 for an unknown upload and 409 once the upload is completed', async () => {
    const ctx = await setup();
    expect((await putPart(ctx, newId(START), 1, 'hello world')).status).toBe(404);
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    expect((await complete(ctx, uploadId)).status).toBe(200);
    const res = await putPart(ctx, uploadId, 1, 'hello world');
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'conflict' } });
  });

  it('drops an oversize part instead of leaving a later complete as an opaque 500', async () => {
    const ctx = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { uploadId } = await create(ctx);
    expect((await putPart(ctx, uploadId, 1, 'hello world')).status).toBe(200);
    const over = await call(ctx.app, 'PUT', `/api/admin/uploads/${uploadId}/parts/1`, {
      cookie: ctx.admin.cookie,
      body: enc.encode('this is much longer than eleven bytes'),
      headers: { 'Content-Length': '11' },
    });
    expect(over.status).toBe(413);
    expect(await over.json()).toMatchObject({ error: { code: 'payload_too_large' } });
    // The rejected bytes must not stay recorded, or complete assembles a stale etag and 500s.
    expect((await uploads.findById(db, uploadId))?.parts).toEqual([]);
    const done = await complete(ctx, uploadId);
    expect(done.status).toBe(409);
    expect(await done.json()).toMatchObject({
      error: { code: 'conflict', details: { missingParts: [1] } },
    });
    expect((await putPart(ctx, uploadId, 1, 'hello world')).status).toBe(200);
    const ok = await complete(ctx, uploadId);
    expect(ok.status).toBe(200);
    const { versionId } = (await ok.json()) as { versionId: string };
    expect(
      await (await env.BUCKET.get((await versions.findById(db, versionId))!.sourceKey!))!.text(),
    ).toBe('hello world');
  });

  it('replaces a part that is sent twice', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'aaaaaaaaaaa');
    await putPart(ctx, uploadId, 1, 'bbbbbbbbbbb');
    expect((await uploads.findById(db, uploadId))?.parts).toHaveLength(1);
    expect((await complete(ctx, uploadId)).status).toBe(200);
    const row = await env.DB.prepare('SELECT source_key FROM video_versions').first<{
      source_key: string;
    }>();
    expect(await (await env.BUCKET.get(row!.source_key))!.text()).toBe('bbbbbbbbbbb');
  });
});

// ------------------------------------------------------------------ resume

describe('GET /api/admin/uploads/:id (resume)', () => {
  it('lists the parts stored so far, ascending: after parts 1 and 3 it is [1, 3]', async () => {
    const ctx = await setup();
    const { uploadId, partCount } = await create(ctx, finalBody({ size: 2 * PART + 10 }));
    expect(partCount).toBe(3);

    const empty = await call(ctx.app, 'GET', `/api/admin/uploads/${uploadId}`, {
      cookie: ctx.admin.cookie,
    });
    expect(await empty.json()).toEqual({ uploadedParts: [] });

    expect((await putPart(ctx, uploadId, 3, '0123456789')).status).toBe(200);
    expect((await putPart(ctx, uploadId, 1, new Uint8Array(PART).fill(1))).status).toBe(200);

    const res = await call(ctx.app, 'GET', `/api/admin/uploads/${uploadId}`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ uploadedParts: [1, 3] });
  }, 20_000);

  it('is 404 for an unknown upload', async () => {
    const ctx = await setup();
    const res = await call(ctx.app, 'GET', `/api/admin/uploads/${newId(START)}`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(404);
  });
});

// ------------------------------------------------------------------ complete: final cut

describe('POST /api/admin/uploads/:id/complete (final cut)', () => {
  it('rejects a completion with a missing part (409) and succeeds once it arrives', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx, finalBody({ size: PART + 7 }));
    await putPart(ctx, uploadId, 2, '1234567');
    const missing = await complete(ctx, uploadId);
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({
      error: { code: 'conflict', details: { missingParts: [1] } },
    });
    expect((await uploadRow(uploadId))?.['completed_at']).toBeNull();
    expect(ctx.workflow.started).toEqual([]);

    await putPart(ctx, uploadId, 1, new Uint8Array(PART).fill(7));
    const ok = await complete(ctx, uploadId);
    expect(ok.status).toBe(200);
    const { videoId, versionId } = (await ok.json()) as { videoId: string; versionId: string };
    const stored = await env.BUCKET.head(
      `videos/${videoId}/versions/${versionId}/source/Talk-to-Data.mp4`,
    );
    expect(stored?.size).toBe(PART + 7);
    expect(stored?.httpMetadata?.contentType).toBe('video/mp4');
  });

  it('creates the video and version 1, starts the workflow and records an audit entry', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const res = await complete(ctx, uploadId);
    expect(res.status).toBe(200);
    const { videoId, versionId } = (await res.json()) as { videoId: string; versionId: string };

    expect(await videos.findById(db, videoId)).toMatchObject({
      title: 'Talk to Data',
      status: 'processing',
      ownerUserId: ctx.admin.user.id,
      createdBy: ctx.admin.user.id,
      currentVersionId: versionId,
      publishedVersionId: null,
    });
    expect(await versions.findById(db, versionId)).toMatchObject({
      videoId,
      number: 1,
      status: 'processing',
      sourceSize: 11,
      sourceName: 'Talk to Data.mp4',
      workflowId: expect.stringMatching(new RegExp(`^${versionId}-[0-9A-HJKMNP-TV-Z]{26}$`)),
      sourceKey: `videos/${videoId}/versions/${versionId}/source/Talk-to-Data.mp4`,
    });
    expect(ctx.workflow.started).toEqual([versionId]);
    expect(
      await (await env.BUCKET.get((await versions.findById(db, versionId))!.sourceKey!))!.text(),
    ).toBe('hello world');
    expect((await uploadRow(uploadId))?.['completed_at']).toBe(START);

    const [audit] = await audits('upload.complete');
    expect(audit).toMatchObject({
      actor_type: 'user',
      actor_id: ctx.admin.user.id,
      target_type: 'upload',
      target_id: uploadId,
      created_at: START,
    });
    expect(JSON.parse(audit?.['metadata'] as string)).toMatchObject({
      kind: 'final',
      videoId,
      versionId,
      size: 11,
      contentType: 'video/mp4',
    });
    // Filenames can carry personal data: the audit row keeps size and type only.
    expect(audit?.['metadata']).not.toMatch(/filename|Talk/);
  });

  it('trims a long filename into a title of at most 200 characters', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx, finalBody({ filename: `  ${'t'.repeat(245)}  .mp4` }));
    await putPart(ctx, uploadId, 1, 'hello world');
    const { videoId } = (await (await complete(ctx, uploadId)).json()) as { videoId: string };
    expect((await videos.findById(db, videoId))?.title).toBe('t'.repeat(200));
  });

  it('completing twice returns the same ids and creates nothing the second time', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const first = await complete(ctx, uploadId);
    expect(first.status).toBe(200);
    const body = (await first.json()) as { videoId: string; versionId: string };
    const again = await complete(ctx, uploadId);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(body);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM videos').first<{ n: number }>())?.n,
    ).toBe(1);
    expect(ctx.workflow.started).toHaveLength(1);
  });

  it('lets only one of two simultaneous completions win', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const results = await Promise.all([complete(ctx, uploadId), complete(ctx, uploadId)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(ctx.workflow.started).toHaveLength(1);
  });

  it('returns the same videoId and versionId when the owner completes again', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const first = await complete(ctx, uploadId);
    expect(first.status).toBe(200);
    const body = (await first.json()) as { videoId: string; versionId: string };

    const again = await complete(ctx, uploadId);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ videoId: body.videoId, versionId: body.versionId });
    expect(await count('videos')).toBe(1);
    expect(await count('video_versions')).toBe(1);
    expect(ctx.workflow.started).toEqual([body.versionId]);
    expect(await audits('upload.complete')).toHaveLength(1);
  });

  it('adds version 2 to an existing video and leaves a published video published', async () => {
    const ctx = await setup();
    const { videoId, versionId: v1 } = await seedVideo(ctx, 'published');
    const { uploadId } = await create(
      ctx,
      finalBody({ videoId, filename: 'v2 cut.mov', contentType: 'video/quicktime' }),
    );
    await putPart(ctx, uploadId, 1, 'hello world');
    const res = await complete(ctx, uploadId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { videoId: string; versionId: string };
    expect(body.videoId).toBe(videoId);

    expect(await versions.findById(db, body.versionId)).toMatchObject({
      number: 2,
      status: 'processing',
      videoId,
      workflowId: expect.stringMatching(new RegExp(`^${body.versionId}-[0-9A-HJKMNP-TV-Z]{26}$`)),
    });
    expect(await videos.findById(db, videoId)).toMatchObject({
      title: 'Existing',
      status: 'published',
      publishedVersionId: v1,
      currentVersionId: body.versionId,
    });
    expect(ctx.workflow.started).toEqual([body.versionId]);
  });

  it('keeps a synthetic boolean off a new version and off a source file', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx, 'published');
    const flag = () =>
      env.DB.prepare('SELECT synthetic FROM videos WHERE id = ?')
        .bind(videoId)
        .first<{ synthetic: number }>();

    const version = await create(ctx, finalBody({ videoId, synthetic: true }));
    expect(version.res.status).toBe(201);
    // The route stores the flag only when this upload creates the story.
    expect((await uploadRow(version.uploadId))?.['synthetic']).toBe(0);
    await putPart(ctx, version.uploadId, 1, 'hello world');
    expect((await complete(ctx, version.uploadId)).status).toBe(200);
    expect((await flag())?.synthetic).toBe(0);

    const source = await create(ctx, {
      kind: 'source',
      filename: 'raw.braw',
      size: 5,
      contentType: 'application/zip',
      videoId,
      synthetic: true,
    });
    expect(source.res.status).toBe(201);
    expect((await uploadRow(source.uploadId))?.['synthetic']).toBe(0);
    expect((await flag())?.synthetic).toBe(0);
  });

  it('is 404 when the video was deleted after the upload started', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const { uploadId } = await create(ctx, finalBody({ videoId }));
    await putPart(ctx, uploadId, 1, 'hello world');
    await env.DB.prepare(`UPDATE videos SET status = 'deleted' WHERE id = ?`).bind(videoId).run();
    expect((await complete(ctx, uploadId)).status).toBe(404);
    expect((await uploadRow(uploadId))?.['completed_at']).toBeNull();
  });

  it('releases the claim and reports a conflict when the stored upload is already gone', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const row = await uploadRow(uploadId);
    await ctx.deps.storage.abortMultipart(row?.['key'] as string, row?.['r2_upload_id'] as string);
    const res = await complete(ctx, uploadId);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: 'conflict', message: 'The stored upload is no longer available' },
    });
    const after = await uploadRow(uploadId);
    expect(after?.['completed_at']).toBeNull();
    expect(after?.['claimed_at']).toBeNull();
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM videos').first<{ n: number }>())?.n,
    ).toBe(0);
  });

  it('stays a 500 when storage fails for a reason other than a missing multipart', async () => {
    const ctx = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    vi.spyOn(ctx.deps.storage, 'completeMultipart').mockRejectedValue(
      new Error('storage unavailable'),
    );
    const res = await complete(ctx, uploadId);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: 'internal' } });
    const after = await uploadRow(uploadId);
    expect(after?.['completed_at']).toBeNull();
    expect(after?.['claimed_at']).toBeNull();
  });

  it('pins the R2 missing-multipart error: the binding does not throw NoSuchUpload', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const row = await uploadRow(uploadId);
    const key = String(row?.['key']);
    const r2UploadId = String(row?.['r2_upload_id']);
    await ctx.deps.storage.abortMultipart(key, r2UploadId);
    const real = ctx.deps.storage.completeMultipart.bind(ctx.deps.storage);
    let captured: unknown;
    vi.spyOn(ctx.deps.storage, 'completeMultipart').mockImplementation(async (...args) => {
      try {
        await real(...args);
      } catch (err) {
        captured = err;
        throw err;
      }
    });
    expect((await complete(ctx, uploadId)).status).toBe(409);
    expect(captured).toBeInstanceOf(Error);
    const thrown = captured as Error;
    // Abort of an already-gone multipart resolves. Complete is what throws, and the binding
    // does not set name NoSuchUpload: the code 10024 is only in the message.
    expect(thrown.name).toBe('Error');
    expect(thrown.message).toBe(
      'completeMultipartUpload: The specified multipart upload does not exist. (10024)',
    );
    expect(thrown.message).not.toContain(key.slice(key.lastIndexOf('/') + 1));
    expect('code' in thrown).toBe(false);
  });

  /** Makes every INSERT into `table` fail until the returned function is called. */
  async function breakInserts(table: string) {
    await env.DB.prepare(
      `CREATE TRIGGER broken_${table} BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'broken'); END`,
    ).run();
    return () => env.DB.prepare(`DROP TRIGGER broken_${table}`).run();
  }

  const count = async (table: string) =>
    (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;

  it('recovers when the database fails after storage assembled the object: the retry succeeds', async () => {
    const ctx = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const row = await uploadRow(uploadId);

    const repair = await breakInserts('video_versions');
    expect((await complete(ctx, uploadId)).status).toBe(500);
    await repair();
    // Assembled in storage, nothing recorded, claim given back.
    expect((await env.BUCKET.head(row?.['key'] as string))?.size).toBe(11);
    expect(await count('videos')).toBe(0);
    expect((await uploadRow(uploadId))?.['completed_at']).toBeNull();

    const retry = await complete(ctx, uploadId);
    expect(retry.status).toBe(200);
    const { videoId, versionId } = (await retry.json()) as { videoId: string; versionId: string };
    expect(await videos.findById(db, videoId)).toMatchObject({ currentVersionId: versionId });
    expect(await versions.findById(db, versionId)).toMatchObject({
      workflowId: expect.stringMatching(new RegExp(`^${versionId}-[0-9A-HJKMNP-TV-Z]{26}$`)),
    });
    expect(await (await env.BUCKET.get(row?.['key'] as string))!.text()).toBe('hello world');
    expect(ctx.workflow.started).toEqual([versionId]);
  });

  it('commits the audit entry with the rows: an audit failure leaves nothing stuck, and the retry works', async () => {
    const ctx = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');

    const repair = await breakInserts('audit_log');
    expect((await complete(ctx, uploadId)).status).toBe(500);
    await repair();
    expect(await count('videos')).toBe(0);
    expect(await count('video_versions')).toBe(0);
    expect(ctx.workflow.started).toEqual([]);
    expect((await uploadRow(uploadId))?.['completed_at']).toBeNull();

    const retry = await complete(ctx, uploadId);
    expect(retry.status).toBe(200);
    expect(await count('video_versions')).toBe(1);
    expect(await audits('upload.complete')).toHaveLength(1);
    expect(ctx.workflow.started).toHaveLength(1);
  });

  it('commits a source file with its audit entry atomically too', async () => {
    const ctx = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { videoId } = await seedVideo(ctx);
    const { uploadId } = await create(ctx, {
      kind: 'source',
      filename: 'a.zip',
      size: 3,
      contentType: 'application/zip',
      videoId,
    });
    await putPart(ctx, uploadId, 1, 'abc');
    const repair = await breakInserts('audit_log');
    expect((await complete(ctx, uploadId)).status).toBe(500);
    await repair();
    expect(await count('source_files')).toBe(0);
    expect((await complete(ctx, uploadId)).status).toBe(200);
    expect(await count('source_files')).toBe(1);
  });

  it('leaves a clearly failed version when the workflow cannot be started', async () => {
    const broken: Workflow = {
      start: () => Promise.reject(new Error('workflow down')),
    };
    const ctx = await setup({ workflow: broken });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    expect((await complete(ctx, uploadId)).status).toBe(500);

    // The video, version and audit entry are committed; the version says why it is not processing.
    const version = await env.DB.prepare(
      'SELECT status, error, workflow_id FROM video_versions',
    ).first<Record<string, unknown>>();
    expect(version).toMatchObject({
      status: 'failed',
      error: 'Processing could not be started',
    });
    expect(version?.['workflow_id']).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(await count('videos')).toBe(1);
    expect(await audits('upload.complete')).toHaveLength(1);
    expect((await uploadRow(uploadId))?.['completed_at']).toBe(START);
    const retry = await complete(ctx, uploadId);
    expect(retry.status).toBe(200);
    const ids = (await retry.json()) as { videoId: string; versionId: string };
    expect(await versions.findById(db, ids.versionId)).toMatchObject({
      status: 'failed',
      videoId: ids.videoId,
    });
    expect(await count('video_versions')).toBe(1);
    expect(ctx.workflow.started).toEqual([]);
  });

  it('refuses a second complete from someone who does not own the upload', async () => {
    const ctx = await setup();
    const other = await signedIn(ctx.deps, 'admin');
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const first = await complete(ctx, uploadId);
    expect(first.status).toBe(200);
    const again = await call(ctx.app, 'POST', `/api/admin/uploads/${uploadId}/complete`, {
      cookie: other.cookie,
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: { code: 'conflict' } });
    expect(await count('video_versions')).toBe(1);
    expect(ctx.workflow.started).toHaveLength(1);
  });

  it('stores the workflow id atomically and marks the version failed for reprocess if workflow.start fails', async () => {
    const ctx = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const originalStart = ctx.workflow.start.bind(ctx.workflow);
    ctx.workflow.start = async () => {
      throw new Error('workflow unavailable');
    };
    const res = await complete(ctx, uploadId);
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: { code: 'internal' } });
    ctx.workflow.start = originalStart;

    const version = await env.DB.prepare(
      'SELECT id, video_id, status, error, workflow_id FROM video_versions',
    ).first<{
      id: string;
      video_id: string;
      status: string;
      error: string | null;
      workflow_id: string | null;
    }>();
    expect(version).toMatchObject({
      status: 'failed',
      error: 'Processing could not be started',
    });
    expect(version?.workflow_id).toBeTruthy();
    const firstRunId = version?.workflow_id;
    const again = await call(
      ctx.app,
      'POST',
      `/api/admin/videos/${version?.video_id}/versions/${version?.id}/reprocess`,
      { cookie: ctx.admin.cookie },
    );
    expect(again.status).toBe(202);
    const next = await versions.findById(db, version!.id);
    expect(next).toMatchObject({ status: 'processing' });
    expect(next?.workflowId).toBeTruthy();
    expect(next?.workflowId).not.toBe(firstRunId);
  });
});

// ------------------------------------------------------------------ complete: source

describe('POST /api/admin/uploads/:id/complete (source file)', () => {
  it('creates the source_files row and downloads it back, admin only', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const { uploadId } = await create(ctx, {
      kind: 'source',
      filename: 'Prise de vue "été" #1.braw',
      size: 9,
      contentType: 'application/x-raw',
      videoId,
    });
    await putPart(ctx, uploadId, 1, 'raw bytes');
    const res = await complete(ctx, uploadId);
    expect(res.status).toBe(200);
    const { sourceId } = (await res.json()) as { sourceId: string };

    const row = await env.DB.prepare('SELECT * FROM source_files WHERE id = ?')
      .bind(sourceId)
      .first<Record<string, unknown>>();
    expect(row).toMatchObject({
      video_id: videoId,
      name: 'Prise de vue "été" #1.braw',
      size: 9,
      content_type: 'application/x-raw',
      created_by: ctx.admin.user.id,
      key: `sources/${videoId}/${sourceId}/Prise-de-vue-t-1.braw`,
    });
    expect(ctx.workflow.started).toEqual([]);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM video_versions').first<{ n: number }>())?.n,
    ).toBe(1);
    const [audit] = await audits('upload.complete');
    expect(JSON.parse(audit?.['metadata'] as string)).toMatchObject({
      kind: 'source',
      videoId,
      sourceId,
    });
    expect(audit?.['metadata']).not.toMatch(/filename|Prise/);

    const dl = await call(ctx.app, 'GET', `/api/admin/sources/${sourceId}/download`, {
      cookie: ctx.admin.cookie,
    });
    expect(dl.status).toBe(200);
    // Always a download, never a renderable type: the stored (client-declared) type is not echoed.
    expect(dl.headers.get('content-type')).toBe('application/octet-stream');
    expect(dl.headers.get('content-length')).toBe('9');
    expect(dl.headers.get('cache-control')).toBe('private, no-store');
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff');
    expect(dl.headers.get('content-disposition')).toBe(
      `attachment; filename="Prise de vue __t__ #1.braw"; filename*=UTF-8''Prise%20de%20vue%20%22%C3%A9t%C3%A9%22%20%231.braw`,
    );
    expect(await bodyText(dl)).toBe('raw bytes');

    const [download] = await audits('source.download');
    expect(download).toMatchObject({
      actor_id: ctx.admin.user.id,
      target_type: 'source_file',
      target_id: sourceId,
    });
    expect(JSON.parse(download?.['metadata'] as string)).toEqual({
      videoId,
      size: 9,
      contentType: 'application/x-raw',
    });
    expect(
      (
        await call(ctx.app, 'GET', `/api/admin/sources/${sourceId}/download`, {
          cookie: ctx.member.cookie,
        })
      ).status,
    ).toBe(403);
  });

  it('is 404 when the video was deleted after the upload started', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const { uploadId } = await create(ctx, {
      kind: 'source',
      filename: 'a.zip',
      size: 3,
      contentType: 'application/zip',
      videoId,
    });
    await putPart(ctx, uploadId, 1, 'abc');
    await env.DB.prepare(`UPDATE videos SET status = 'deleted' WHERE id = ?`).bind(videoId).run();
    expect((await complete(ctx, uploadId)).status).toBe(404);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM source_files').first<{ n: number }>())?.n,
    ).toBe(0);
  });

  it('returns the same source id when the owner completes again', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const { uploadId } = await create(ctx, {
      kind: 'source',
      filename: 'a.zip',
      size: 3,
      contentType: 'application/zip',
      videoId,
    });
    await putPart(ctx, uploadId, 1, 'abc');
    const first = await complete(ctx, uploadId);
    expect(first.status).toBe(200);
    const body = (await first.json()) as { videoId: string; sourceId: string };
    const again = await complete(ctx, uploadId);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ videoId: body.videoId, sourceId: body.sourceId });
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM source_files').first<{ n: number }>())?.n,
    ).toBe(1);
    expect(await audits('upload.complete')).toHaveLength(1);
    expect(ctx.workflow.started).toEqual([]);
  });
});

// ------------------------------------------------------------------ abort

describe('DELETE /api/admin/uploads/:id', () => {
  it('removes the upload row, discards the storage upload and audits it', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const row = await uploadRow(uploadId);

    const res = await call(ctx.app, 'DELETE', `/api/admin/uploads/${uploadId}`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(204);
    expect(await uploadRow(uploadId)).toBeNull();
    await expect(
      ctx.deps.storage.completeMultipart(row?.['key'] as string, row?.['r2_upload_id'] as string, [
        { partNumber: 1, etag: 'x' },
      ]),
    ).rejects.toThrow();
    const [audit] = await audits('upload.abort');
    expect(audit).toMatchObject({
      actor_id: ctx.admin.user.id,
      target_type: 'upload',
      target_id: uploadId,
    });
    const abortMeta = JSON.parse(audit?.['metadata'] as string) as Record<string, unknown>;
    expect(Object.keys(abortMeta).sort()).toEqual(['contentType', 'kind', 'size']);

    // gone: later requests find nothing
    expect(
      (
        await call(ctx.app, 'DELETE', `/api/admin/uploads/${uploadId}`, {
          cookie: ctx.admin.cookie,
        })
      ).status,
    ).toBe(404);
    expect((await putPart(ctx, uploadId, 1, 'hello world')).status).toBe(404);
  });

  it('refuses to abort a completed upload', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    await complete(ctx, uploadId);
    const res = await call(ctx.app, 'DELETE', `/api/admin/uploads/${uploadId}`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(409);
    expect(await uploadRow(uploadId)).not.toBeNull();
  });

  it('leaves a live claim and its parts alone, and complete succeeds after the lease', async () => {
    const clock = { t: START, now: () => clock.t };
    const ctx = await setup({ clock });
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    expect(await uploads.claimCompletion(db, uploadId, clock.t)).toBe(true);

    const abort = vi.spyOn(ctx.deps.storage, 'abortMultipart');
    const res = await call(ctx.app, 'DELETE', `/api/admin/uploads/${uploadId}`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(409);
    expect(abort).not.toHaveBeenCalled();
    expect(await uploadRow(uploadId)).not.toBeNull();
    expect(await audits('upload.abort')).toHaveLength(0);

    clock.t = START + uploads.UPLOAD_CLAIM_LEASE_MS;
    const done = await complete(ctx, uploadId);
    expect(done.status).toBe(200);
    expect((await uploadRow(uploadId))?.['completed_at']).toBe(clock.t);
  });

  it('aborts storage only after the row delete has removed it', async () => {
    const ctx = await setup();
    const { uploadId } = await create(ctx);
    await putPart(ctx, uploadId, 1, 'hello world');
    const real = ctx.deps.storage.abortMultipart.bind(ctx.deps.storage);
    const order: string[] = [];
    vi.spyOn(ctx.deps.storage, 'abortMultipart').mockImplementation(async (key, r2UploadId) => {
      order.push(
        (await uploadRow(uploadId)) === null ? 'abort-after-delete' : 'abort-before-delete',
      );
      await real(key, r2UploadId);
    });

    const res = await call(ctx.app, 'DELETE', `/api/admin/uploads/${uploadId}`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(204);
    expect(order).toEqual(['abort-after-delete']);
    expect(await uploadRow(uploadId)).toBeNull();
  });

  it('remembers a failed abort and the next retention run clears it, including when the multipart is already gone', async () => {
    const ctx = await setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const real = ctx.deps.storage.abortMultipart.bind(ctx.deps.storage);
    const modes = new Map<string, 'throw' | 'ok' | 'missing'>();
    vi.spyOn(ctx.deps.storage, 'abortMultipart').mockImplementation(async (key, r2UploadId) => {
      const mode = modes.get(r2UploadId);
      if (mode === 'throw') throw new Error('network');
      if (mode === 'missing') {
        throw new Error(
          'abortMultipartUpload: The specified multipart upload does not exist. (10024)',
        );
      }
      if (mode === 'ok') return;
      await real(key, r2UploadId);
    });

    const { uploadId: failedId } = await create(ctx);
    await putPart(ctx, failedId, 1, 'hello world');
    const failedRow = await uploadRow(failedId);
    const failedKey = String(failedRow?.['key']);
    const failedUploadId = String(failedRow?.['r2_upload_id']);
    const filename = failedKey.slice(failedKey.lastIndexOf('/') + 1);
    modes.set(failedUploadId, 'throw');

    const denied = await call(ctx.app, 'DELETE', `/api/admin/uploads/${failedId}`, {
      cookie: ctx.admin.cookie,
    });
    expect(denied.status).toBe(204);
    expect(await uploadRow(failedId)).toBeNull();
    const pending = await env.DB.prepare(
      'SELECT key, r2_upload_id FROM upload_aborts WHERE r2_upload_id = ?',
    )
      .bind(failedUploadId)
      .all<{ key: string; r2_upload_id: string }>();
    expect(pending.results).toEqual([{ key: failedKey, r2_upload_id: failedUploadId }]);
    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logged).toContain(failedUploadId);
    expect(logged).toContain(failedKey.slice(0, failedKey.lastIndexOf('/')));
    expect(logged).toContain('Error');
    expect(logged).not.toContain(filename);

    modes.set(failedUploadId, 'ok');
    await runRetention({ store: createRetentionStore(db), storage: ctx.deps.storage }, START);
    expect(
      (
        await env.DB.prepare('SELECT id FROM upload_aborts WHERE r2_upload_id = ?')
          .bind(failedUploadId)
          .all()
      ).results,
    ).toEqual([]);

    const { uploadId: missingId } = await create(ctx, finalBody({ filename: 'Other Cut.mp4' }));
    await putPart(ctx, missingId, 1, 'hello world');
    const missingRow = await uploadRow(missingId);
    const missingUploadId = String(missingRow?.['r2_upload_id']);
    modes.set(missingUploadId, 'throw');
    expect(
      (
        await call(ctx.app, 'DELETE', `/api/admin/uploads/${missingId}`, {
          cookie: ctx.admin.cookie,
        })
      ).status,
    ).toBe(204);
    expect(await uploadRow(missingId)).toBeNull();
    modes.set(missingUploadId, 'missing');
    await runRetention({ store: createRetentionStore(db), storage: ctx.deps.storage }, START);
    expect(
      (
        await env.DB.prepare('SELECT id FROM upload_aborts WHERE r2_upload_id = ?')
          .bind(missingUploadId)
          .all()
      ).results,
    ).toEqual([]);
  });

  it('deletes the row on the 8th failed attempt and logs only the id, the prefix, and the reason', async () => {
    const ctx = await setup();
    const key = 'videos/v/versions/ver/source/Board-Cut.mp4';
    await env.DB.prepare(
      `INSERT INTO upload_aborts (id, key, r2_upload_id, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind('young', key, 'up-young', START)
      .run();
    vi.spyOn(ctx.deps.storage, 'abortMultipart').mockRejectedValue(new Error('network'));
    const logs: [string, unknown][] = [];
    const run = () =>
      runRetention(
        {
          store: createRetentionStore(db),
          storage: ctx.deps.storage,
          log: (event, data) => logs.push([event, data]),
        },
        START,
      );
    for (let n = 0; n < UPLOAD_ABORT_MAX_ATTEMPTS - 1; n += 1) await run();
    // The next retry still has to name the object, so the key stays.
    expect((await env.DB.prepare('SELECT key, attempts FROM upload_aborts').all()).results).toEqual(
      [{ key, attempts: UPLOAD_ABORT_MAX_ATTEMPTS - 1 }],
    );
    logs.length = 0;
    await run();
    expect((await env.DB.prepare('SELECT key FROM upload_aborts').all()).results).toEqual([]);
    const drops = logs.filter(([event]) => event === 'retention.uploadAbortDropped');
    expect(drops).toEqual([
      [
        'retention.uploadAbortDropped',
        { uploadId: 'up-young', keyPrefix: 'videos/v/versions/ver/source', reason: 'attempts' },
      ],
    ]);
    expect(Object.keys(drops[0]![1] as object)).toEqual(['uploadId', 'keyPrefix', 'reason']);
    expect(JSON.stringify(logs)).not.toContain('Board-Cut.mp4');
    expect(JSON.stringify(logs)).not.toContain(key);
  });

  it('deletes the row at 7 days and logs only the id, the prefix, and the reason', async () => {
    const ctx = await setup();
    const key = 'videos/v/versions/old/source/Old-Name.mp4';
    await env.DB.prepare(
      `INSERT INTO upload_aborts (id, key, r2_upload_id, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind('old', key, 'up-old', START - UPLOAD_ABORT_MAX_AGE_MS)
      .run();
    const aborted: string[] = [];
    vi.spyOn(ctx.deps.storage, 'abortMultipart').mockImplementation(async (_key, id) => {
      aborted.push(id);
      throw new Error('network');
    });
    const logs: [string, unknown][] = [];
    await runRetention(
      {
        store: createRetentionStore(db),
        storage: ctx.deps.storage,
        log: (event, data) => logs.push([event, data]),
      },
      START,
    );
    expect(aborted).toEqual([]);
    expect((await env.DB.prepare('SELECT key FROM upload_aborts').all()).results).toEqual([]);
    const drops = logs.filter(([event]) => event === 'retention.uploadAbortDropped');
    expect(drops).toEqual([
      [
        'retention.uploadAbortDropped',
        { uploadId: 'up-old', keyPrefix: 'videos/v/versions/old/source', reason: 'age' },
      ],
    ]);
    expect(Object.keys(drops[0]![1] as object)).toEqual(['uploadId', 'keyPrefix', 'reason']);
    expect(JSON.stringify(logs)).not.toContain('Old-Name.mp4');
    expect(JSON.stringify(logs)).not.toContain(key);
  });

  it('lets only one of two overlapping retention runs abort and count the attempt', async () => {
    const ctx = await setup();
    const key = 'videos/v/versions/ver/source/Talk-to-Data.mp4';
    await env.DB.prepare(
      `INSERT INTO upload_aborts (id, key, r2_upload_id, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind('row', key, 'up-row', START)
      .run();
    let calls = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(ctx.deps.storage, 'abortMultipart').mockImplementation(async () => {
      calls += 1;
      await gate;
      throw new Error('network');
    });
    const run = () =>
      runRetention({ store: createRetentionStore(db), storage: ctx.deps.storage }, START);
    const first = run();
    const second = run();
    await vi.waitFor(() => expect(calls).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toBe(1);
    expect((await env.DB.prepare('SELECT attempts, key FROM upload_aborts').all()).results).toEqual(
      [{ attempts: 1, key }],
    );
    release();
    await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect((await env.DB.prepare('SELECT attempts, key FROM upload_aborts').all()).results).toEqual(
      [{ attempts: 1, key }],
    );
  });
});

// ------------------------------------------------------------------ source download misses

describe('GET /api/admin/sources/:id/download', () => {
  it('is 404 for an unknown id and for a row whose object is gone', async () => {
    const ctx = await setup();
    expect(
      (
        await call(ctx.app, 'GET', `/api/admin/sources/${newId(START)}/download`, {
          cookie: ctx.admin.cookie,
        })
      ).status,
    ).toBe(404);

    const { videoId } = await seedVideo(ctx);
    const id = newId(START);
    await env.DB.prepare(
      `INSERT INTO source_files (id, video_id, key, name, size, content_type, created_at, created_by) VALUES (?, ?, ?, 'x.zip', 1, 'application/zip', ?, ?)`,
    )
      .bind(id, videoId, 'sources/missing', START, ctx.admin.user.id)
      .run();
    expect(
      (
        await call(ctx.app, 'GET', `/api/admin/sources/${id}/download`, {
          cookie: ctx.admin.cookie,
        })
      ).status,
    ).toBe(404);
    expect(await audits('source.download')).toHaveLength(0);
  });

  it('is a plain 404 for an id that is not a ULID (no lookup is made)', async () => {
    const ctx = await setup();
    for (const id of ['x', '%27%20OR%201=1--', '..%2F..%2Fetc', 'a'.repeat(300)]) {
      const res = await call(ctx.app, 'GET', `/api/admin/sources/${id}/download`, {
        cookie: ctx.admin.cookie,
      });
      expect(res.status, id).toBe(404);
    }
  });
});
