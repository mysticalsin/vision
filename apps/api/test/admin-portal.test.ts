import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newId, posterKey, signGrant, sourceFileKey, verifyGrant } from '@vision/core';
import { createDb, schema, sourceFiles, videos } from '@vision/db';
import { MemorySearchIndex } from '@vision/cf';
import { call, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

const START = 1_700_000_000_000;
const SECRET = env.PLAYBACK_SECRET;
const db = createDb(env.DB);

const MASTER =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480\n480p/index.m3u8\n';

beforeEach(async () => {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'audit_log',
      'share_items',
      'shares',
      'video_customers',
      'detections',
      'video_analysis',
      'search_chunks',
      'source_files',
      'uploads',
      'video_versions',
      'videos',
      'customers',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  ]);
});

async function setup() {
  const deps = testDeps();
  const app = testApp(deps);
  const admin = await signedIn(deps, 'admin');
  const member = await signedIn(deps, 'member');
  return { app, deps, admin, member };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

interface SeedOptions {
  title?: string;
  versionStatus?: 'processing' | 'needs_review' | 'ready' | 'failed';
  videoStatus?: 'processing' | 'needs_review' | 'published' | 'archived';
  hls?: boolean;
  at?: number;
  detections?: ('pending' | 'confirmed' | 'dismissed')[];
}

async function seedVideo(ctx: Ctx, opts: SeedOptions = {}) {
  const at = opts.at ?? START;
  const videoId = newId(at);
  const versionId = newId(at);
  const hlsPrefix = `videos/${videoId}/versions/${versionId}/hls/`;
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: opts.title ?? 'Invoice matching',
    sourceKey: `videos/${videoId}/versions/${versionId}/source/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ctx.admin.user.id,
    at,
  });
  const hls = opts.hls ?? true;
  await env.DB.prepare(
    `UPDATE video_versions SET status = ?, hls_prefix = ?, poster_key = ?, error = ? WHERE id = ?`,
  )
    .bind(
      opts.versionStatus ?? 'needs_review',
      hls ? hlsPrefix : null,
      posterKey(videoId, versionId),
      opts.versionStatus === 'failed' ? 'Transcoding failed' : null,
      versionId,
    )
    .run();
  await env.DB.prepare(`UPDATE videos SET status = ? WHERE id = ?`)
    .bind(opts.videoStatus ?? 'needs_review', videoId)
    .run();
  if (hls) {
    await env.BUCKET.put(`${hlsPrefix}master.m3u8`, MASTER);
    await env.BUCKET.put(`${hlsPrefix}480p/index.m3u8`, '#EXTM3U\n#EXTINF:6,\nseg_00000.ts\n');
  }
  for (const [i, status] of (opts.detections ?? []).entries()) {
    await db.insert(schema.detections).values({
      id: newId(at + i),
      versionId,
      videoId,
      text: 'Globex',
      normalized: 'globex',
      source: 'screen',
      startMs: 1000,
      status,
    });
  }
  return { videoId, versionId, hlsPrefix };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: bodies are asserted field by field
const json = (res: Response) => res.json() as Promise<Record<string, any>>;

describe('POST /api/admin/versions/:versionId/playback-grant', () => {
  it('is admin only', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const path = `/api/admin/versions/${v.versionId}/playback-grant`;
    expect((await call(ctx.app, 'POST', path, { cookie: ctx.member.cookie })).status).toBe(403);
    expect((await call(ctx.app, 'POST', path)).status).toBe(401);
  });

  it('issues a version-bound grant that plays an unpublished version', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const res = await call(ctx.app, 'POST', `/api/admin/versions/${v.versionId}/playback-grant`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.base).toBe(`/api/play/${body.grant}/`);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await verifyGrant(body.grant, SECRET, START)).toEqual({
      sub: `user:${ctx.admin.user.id}`,
      videoId: v.videoId,
      versionId: v.versionId,
      exp: body.exp,
    });
    const master = await ctx.app.request(`${ORIGIN}/api/play/${body.grant}/master.m3u8`);
    expect(master.status).toBe(200);
    expect(new TextDecoder().decode(await master.arrayBuffer())).toContain(
      `/api/play/${body.grant}/480p/index.m3u8`,
    );
    const rendition = await ctx.app.request(`${ORIGIN}/api/play/${body.grant}/480p/index.m3u8`);
    expect(rendition.status).toBe(200);
  });

  it('is not honoured for a grant a member holds for an unpublished version', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const forged = await signGrant(
      {
        sub: `user:${ctx.member.user.id}`,
        videoId: v.videoId,
        versionId: v.versionId,
        exp: START + 60_000,
      },
      SECRET,
    );
    const res = await ctx.app.request(`${ORIGIN}/api/play/${forged}/master.m3u8`);
    expect(res.status).toBe(403);
  });

  it('is not honoured once its user is no longer an admin', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const granted = await json(
      await call(ctx.app, 'POST', `/api/admin/versions/${v.versionId}/playback-grant`, {
        cookie: ctx.admin.cookie,
      }),
    );
    await env.DB.prepare(`UPDATE users SET role = 'member' WHERE id = ?`)
      .bind(ctx.admin.user.id)
      .run();
    const res = await ctx.app.request(`${ORIGIN}/api/play/${granted.grant}/master.m3u8`);
    expect(res.status).toBe(403);
  });

  it('is 404 for a version that is still processing, unknown, or of a deleted video', async () => {
    const ctx = await setup();
    const processing = await seedVideo(ctx, { versionStatus: 'processing', hls: false });
    const path = (id: string) => `/api/admin/versions/${id}/playback-grant`;
    const post = (id: string) => call(ctx.app, 'POST', path(id), { cookie: ctx.admin.cookie });
    expect((await post(processing.versionId)).status).toBe(404);
    expect((await post(newId(START))).status).toBe(404);
    const gone = await seedVideo(ctx);
    await env.DB.prepare(`UPDATE videos SET status = 'deleted' WHERE id = ?`)
      .bind(gone.videoId)
      .run();
    expect((await post(gone.versionId)).status).toBe(404);
  });
});

describe('DELETE /api/admin/sources/:id', () => {
  async function seedSource(ctx: Ctx) {
    const { videoId } = await seedVideo(ctx);
    const id = newId(START);
    const key = sourceFileKey(videoId, id, 'raw.braw');
    await env.BUCKET.put(key, 'raw bytes');
    await sourceFiles.create(db, {
      id,
      videoId,
      key,
      name: 'raw.braw',
      size: 9,
      contentType: 'application/octet-stream',
      createdBy: ctx.admin.user.id,
      createdAt: START,
    });
    return { id, key, videoId };
  }

  it('is admin only and changes nothing otherwise', async () => {
    const ctx = await setup();
    const s = await seedSource(ctx);
    const path = `/api/admin/sources/${s.id}`;
    expect((await call(ctx.app, 'DELETE', path, { cookie: ctx.member.cookie })).status).toBe(403);
    expect((await call(ctx.app, 'DELETE', path)).status).toBe(401);
    expect(await sourceFiles.findById(db, s.id)).not.toBeNull();
    expect(await env.BUCKET.head(s.key)).not.toBeNull();
  });

  it('removes the row and the stored file and audits it without the filename', async () => {
    const ctx = await setup();
    const s = await seedSource(ctx);
    const res = await call(ctx.app, 'DELETE', `/api/admin/sources/${s.id}`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(204);
    expect(await sourceFiles.findById(db, s.id)).toBeNull();
    expect(await env.BUCKET.head(s.key)).toBeNull();
    const audit = await env.DB.prepare(
      `SELECT * FROM audit_log WHERE action = 'source.delete'`,
    ).all<Record<string, unknown>>();
    expect(audit.results).toHaveLength(1);
    expect(audit.results[0]).toMatchObject({
      actor_id: ctx.admin.user.id,
      target_type: 'source_file',
      target_id: s.id,
    });
    expect(JSON.stringify(audit.results[0])).not.toContain('raw.braw');

    const again = await call(ctx.app, 'DELETE', `/api/admin/sources/${s.id}`, {
      cookie: ctx.admin.cookie,
    });
    expect(again.status).toBe(404);
  });
});

describe('GET /api/admin/review-queue', () => {
  it('lists versions waiting for review, oldest first, with detection counts and who uploaded them', async () => {
    const ctx = await setup();
    const newer = await seedVideo(ctx, {
      title: 'Newer',
      at: START + 5000,
      detections: ['pending'],
    });
    const older = await seedVideo(ctx, {
      title: 'Older',
      at: START,
      detections: ['pending', 'dismissed', 'confirmed'],
    });
    await seedVideo(ctx, { title: 'Done', versionStatus: 'ready', videoStatus: 'published' });
    await seedVideo(ctx, { title: 'Busy', versionStatus: 'processing', hls: false });

    expect(
      (await call(ctx.app, 'GET', '/api/admin/review-queue', { cookie: ctx.member.cookie })).status,
    ).toBe(403);
    const res = await call(ctx.app, 'GET', '/api/admin/review-queue', { cookie: ctx.admin.cookie });
    expect(res.status).toBe(200);
    const { items } = await json(res);
    expect(items.map((i: { title: string }) => i.title)).toEqual(['Older', 'Newer']);
    expect(items[0]).toMatchObject({
      videoId: older.videoId,
      versionId: older.versionId,
      versionNumber: 1,
      detections: { pending: 1, total: 3 },
      posterUrl: `/api/admin/versions/${older.versionId}/poster`,
      uploadedBy: ctx.admin.user.email,
      uploadedAt: START,
      isNewVersion: false,
    });
    expect(items[1]).toMatchObject({
      versionId: newer.versionId,
      detections: { pending: 1, total: 1 },
    });
  });

  it('returns one page and a cursor when limit is set', async () => {
    const ctx = await setup();
    await seedVideo(ctx, { title: 'Older', at: START });
    await seedVideo(ctx, { title: 'Newer', at: START + 5000 });

    const first = await call(ctx.app, 'GET', '/api/admin/review-queue?limit=1', {
      cookie: ctx.admin.cookie,
    });
    expect(first.status).toBe(200);
    const page = await json(first);
    expect(page.items).toHaveLength(1);
    expect(page.items[0].title).toBe('Older');
    expect(page.nextCursor).toEqual(expect.any(String));

    const second = await call(
      ctx.app,
      'GET',
      `/api/admin/review-queue?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
      { cookie: ctx.admin.cookie },
    );
    const rest = await json(second);
    expect(rest.items.map((item: { title: string }) => item.title)).toEqual(['Newer']);
    expect(rest.nextCursor).toBeNull();
  });
});

describe('GET /api/admin/summary', () => {
  it('counts videos by their latest version and the live screenings, with the ten latest actions', async () => {
    const ctx = await setup();
    await seedVideo(ctx, { versionStatus: 'needs_review' });
    await seedVideo(ctx, { versionStatus: 'needs_review' });
    await seedVideo(ctx, { versionStatus: 'processing', hls: false });
    await seedVideo(ctx, { versionStatus: 'failed', hls: false });
    await seedVideo(ctx, { versionStatus: 'ready', videoStatus: 'published' });
    const shareBase = { createdBy: ctx.admin.user.id, createdAt: START };
    await db.insert(schema.shares).values([
      { id: newId(START), tokenHash: 'a', ...shareBase },
      { id: newId(START + 1), tokenHash: 'b', expiresAt: START + 1000, ...shareBase },
      { id: newId(START + 2), tokenHash: 'c', expiresAt: START - 1000, ...shareBase },
      { id: newId(START + 3), tokenHash: 'd', revokedAt: START, ...shareBase },
    ]);
    for (let i = 0; i < 12; i += 1) {
      await env.DB.prepare(
        `INSERT INTO audit_log (id, actor_type, actor_id, action, target_type, target_id, created_at)
         VALUES (?, 'user', ?, 'video.update', 'video', 'x', ?)`,
      )
        .bind(newId(START + i), ctx.admin.user.id, START + i)
        .run();
    }

    expect(
      (await call(ctx.app, 'GET', '/api/admin/summary', { cookie: ctx.member.cookie })).status,
    ).toBe(403);
    const res = await call(ctx.app, 'GET', '/api/admin/summary', { cookie: ctx.admin.cookie });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.counts).toEqual({
      needsReview: 2,
      processing: 1,
      failed: 1,
      published: 1,
      screeningsActive: 2,
    });
    expect(body.recentActivity).toHaveLength(10);
    expect(body.recentActivity[0]).toMatchObject({
      action: 'video.update',
      actorName: ctx.admin.user.email,
      at: START + 11,
    });
  });
});

describe('GET /api/admin/videos filtered by the latest version', () => {
  it('returns only videos whose current version has the asked state', async () => {
    const ctx = await setup();
    await seedVideo(ctx, { title: 'A', versionStatus: 'failed', hls: false });
    await seedVideo(ctx, { title: 'B', versionStatus: 'needs_review' });
    const res = await call(ctx.app, 'GET', '/api/admin/videos?versionStatus=failed', {
      cookie: ctx.admin.cookie,
    });
    const { items } = await json(res);
    expect(items.map((i: { title: string }) => i.title)).toEqual(['A']);
    expect(items[0].currentVersion).toMatchObject({
      status: 'failed',
      error: 'Transcoding failed',
    });
    const bad = await call(ctx.app, 'GET', '/api/admin/videos?versionStatus=nope', {
      cookie: ctx.admin.cookie,
    });
    expect(bad.status).toBe(400);
  });
});

describe('PATCH /api/admin/versions/:versionId/analysis', () => {
  async function seedAnalysis(ctx: Ctx) {
    const v = await seedVideo(ctx);
    await env.DB.prepare(
      `INSERT INTO video_analysis (version_id, transcript, summary, chapters, created_at) VALUES (?, '[]', 'Old summary', '[{"startMs":0,"title":"Intro"}]', ?)`,
    )
      .bind(v.versionId, START)
      .run();
    await env.DB.prepare(
      `INSERT INTO search_chunks (id, video_id, version_id, kind, start_ms, end_ms, text) VALUES (?, ?, ?, 'summary', NULL, NULL, 'Old summary')`,
    )
      .bind(`${v.versionId}:s`, v.videoId, v.versionId)
      .run();
    return v;
  }
  const patch = (ctx: Ctx, versionId: string, json: unknown, cookie = ctx.admin.cookie) =>
    call(ctx.app, 'PATCH', `/api/admin/versions/${versionId}/analysis`, { cookie, json });

  it('is admin only', async () => {
    const ctx = await setup();
    const v = await seedAnalysis(ctx);
    expect((await patch(ctx, v.versionId, { summary: 'x' }, ctx.member.cookie)).status).toBe(403);
  });

  it('saves the summary and chapters, keeps search in step and audits the fields', async () => {
    const search = new MemorySearchIndex();
    const deps = testDeps({ search });
    const ctx = { ...(await setup()), app: testApp(deps), deps };
    const admin = await signedIn(deps, 'admin');
    const v = await seedAnalysis({ ...ctx, admin });
    const res = await patch(
      ctx,
      v.versionId,
      {
        summary: 'A new summary about invoices.',
        chapters: [
          { startMs: 0, title: 'Welcome' },
          { startMs: 30000, title: 'Matching' },
        ],
      },
      admin.cookie,
    );
    expect(res.status).toBe(200);
    const row = await env.DB.prepare(
      'SELECT summary, chapters FROM video_analysis WHERE version_id = ?',
    )
      .bind(v.versionId)
      .first<{ summary: string; chapters: string }>();
    expect(row?.summary).toBe('A new summary about invoices.');
    expect(JSON.parse(row?.chapters ?? '[]')).toHaveLength(2);
    const chunk = await env.DB.prepare('SELECT text FROM search_chunks WHERE id = ?')
      .bind(`${v.versionId}:s`)
      .first<{ text: string }>();
    expect(chunk?.text).toBe('A new summary about invoices.');
    const fts = await env.DB.prepare(
      `SELECT count(*) AS n FROM search_fts WHERE search_fts MATCH 'invoices'`,
    ).first<{ n: number }>();
    expect(fts?.n).toBe(1);
    expect(
      await search.query(
        await deps.ai.embed(['A new summary about invoices.']).then((r) => r[0] as number[]),
        1,
      ),
    ).toHaveLength(1);
    const audit = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'version.analysis_update'`,
    ).first<{ metadata: string }>();
    expect(JSON.parse(audit?.metadata ?? '{}')).toEqual({
      videoId: v.videoId,
      fields: ['summary', 'chapters'],
    });
  });

  it('removes the summary chunk when the summary is cleared, and validates the body', async () => {
    const ctx = await setup();
    const v = await seedAnalysis(ctx);
    expect((await patch(ctx, v.versionId, {})).status).toBe(400);
    expect(
      (await patch(ctx, v.versionId, { chapters: [{ startMs: -1, title: 'x' }] })).status,
    ).toBe(400);
    expect((await patch(ctx, v.versionId, { summary: '  ' })).status).toBe(200);
    const n = await env.DB.prepare('SELECT count(*) AS n FROM search_chunks WHERE version_id = ?')
      .bind(v.versionId)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
    expect((await patch(ctx, newId(START), { summary: 'x' })).status).toBe(404);
  });

  it('surfaces a vector-index failure instead of reporting the saved summary as indexed', async () => {
    const search = new MemorySearchIndex();
    search.upsert = () => Promise.reject(new Error('vectorize down'));
    const deps = testDeps({ search });
    const ctx = { ...(await setup()), app: testApp(deps), deps };
    const admin = await signedIn(deps, 'admin');
    const v = await seedAnalysis({ ...ctx, admin });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await patch(ctx, v.versionId, { summary: 'A saved summary' }, admin.cookie);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: { code: 'unavailable', message: expect.stringMatching(/saved/i) },
    });
    const row = await env.DB.prepare('SELECT summary FROM video_analysis WHERE version_id = ?')
      .bind(v.versionId)
      .first<{ summary: string }>();
    expect(row?.summary).toBe('A saved summary');
  });
});

describe('GET /api/admin/versions/:versionId/frames/:n', () => {
  it('serves the zero-padded frame names the media container writes', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    await env.BUCKET.put(
      `videos/${v.videoId}/versions/${v.versionId}/frames/000.jpg`,
      new Uint8Array([4, 5]),
      {
        httpMetadata: { contentType: 'image/jpeg' },
      },
    );
    const res = await call(ctx.app, 'GET', `/api/admin/versions/${v.versionId}/frames/000`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([4, 5]);
  });
});

describe('analysis edits: duration and the live version', () => {
  async function seeded(ctx: Ctx, durationMs: number | null) {
    const v = await seedVideo(ctx);
    await env.DB.prepare(
      `INSERT INTO video_analysis (version_id, transcript, summary, chapters, created_at) VALUES (?, '[]', 'S', '[]', ?)`,
    )
      .bind(v.versionId, START)
      .run();
    await env.DB.prepare('UPDATE video_versions SET duration_ms = ? WHERE id = ?')
      .bind(durationMs, v.versionId)
      .run();
    return v;
  }
  const patch = (ctx: Ctx, versionId: string, json: unknown) =>
    call(ctx.app, 'PATCH', `/api/admin/versions/${versionId}/analysis`, {
      cookie: ctx.admin.cookie,
      json,
    });

  it('rejects a chapter that starts after the end of the video, naming it', async () => {
    const ctx = await setup();
    const v = await seeded(ctx, 10_000);
    const res = await patch(ctx, v.versionId, {
      chapters: [
        { startMs: 0, title: 'Intro' },
        { startMs: 10_001, title: 'Epilogue' },
      ],
    });
    expect(res.status).toBe(400);
    expect((await json(res)).error.message).toContain('Chapter 2 (Epilogue)');
    // exactly at the end is allowed; nothing was saved by the refusal
    expect(
      (await patch(ctx, v.versionId, { chapters: [{ startMs: 10_000, title: 'End' }] })).status,
    ).toBe(200);
  });

  it('accepts any chapter time while the duration is unknown', async () => {
    const ctx = await setup();
    const v = await seeded(ctx, null);
    expect(
      (await patch(ctx, v.versionId, { chapters: [{ startMs: 80_000_000, title: 'x' }] })).status,
    ).toBe(200);
  });

  it('is locked for the published version, like its detections', async () => {
    const ctx = await setup();
    const v = await seeded(ctx, 10_000);
    await env.DB.prepare(
      `UPDATE videos SET status = 'published', published_version_id = ? WHERE id = ?`,
    )
      .bind(v.versionId, v.videoId)
      .run();
    const res = await patch(ctx, v.versionId, { summary: 'Changed' });
    expect(res.status).toBe(409);
    const row = await env.DB.prepare('SELECT summary FROM video_analysis WHERE version_id = ?')
      .bind(v.versionId)
      .first<{ summary: string }>();
    expect(row?.summary).toBe('S');
  });
});

describe('DELETE /api/admin/sources/:id when storage fails', () => {
  it('still answers 204 once the row and audit entry are committed, and logs the id, never the filename', async () => {
    const base = testDeps();
    const failing = {
      ...base.storage,
      delete: () => Promise.reject(new Error('r2 down')),
    } as unknown as typeof base.storage;
    const deps = testDeps({
      storage: Object.assign(Object.create(base.storage), { delete: failing.delete }),
    });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const ctx = { app, deps, admin, member: admin } as Ctx;
    const { videoId } = await seedVideo(ctx);
    const id = newId(START);
    const key = sourceFileKey(videoId, id, 'raw.braw');
    await sourceFiles.create(db, {
      id,
      videoId,
      key,
      name: 'raw.braw',
      size: 1,
      contentType: null,
      createdBy: admin.user.id,
      createdAt: START,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await call(app, 'DELETE', `/api/admin/sources/${id}`, { cookie: admin.cookie });
    expect(res.status).toBe(204);
    expect(await sourceFiles.findById(db, id)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.any(String), id, 'Error');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('raw.braw');
    warn.mockRestore();
    // a malformed id is a plain 404
    expect(
      (await call(app, 'DELETE', '/api/admin/sources/not-an-id', { cookie: admin.cookie })).status,
    ).toBe(404);
  });
});
