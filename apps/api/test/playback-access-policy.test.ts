import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '@vision/core';
import { createDb, schema, shares, videos } from '@vision/db';
import { ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

/**
 * Master, rendition, and segment bytes are decided by `decideAccess`.
 * A denial is 403. A published prefix mismatch is 404. A bad path is 400
 * only after that decision allows the request.
 */

const START = 1_700_000_000_000;
const SECRET = env.PLAYBACK_SECRET;
const db = createDb(env.DB);
const decisions = vi.spyOn(core, 'decideAccess');

const MASTER =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720\n720p/index.m3u8\n';
const PLAYLIST = '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.000,\nseg_00000.ts\n#EXT-X-ENDLIST\n';

beforeEach(async () => {
  decisions.mockClear();
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((object) => object.key));
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'view_events',
      'view_stats',
      'viewer_sessions',
      'viewers',
      'share_recipients',
      'share_items',
      'shares',
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  ]);
});

async function setup() {
  const deps = testDeps();
  const app = testApp(deps);
  const admin = await signedIn(deps, 'admin');
  const member = await signedIn(deps, 'member');
  return { app, admin, member };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function putHls(prefix: string, body: string) {
  await env.BUCKET.put(`${prefix}master.m3u8`, MASTER);
  await env.BUCKET.put(`${prefix}720p/index.m3u8`, PLAYLIST);
  await env.BUCKET.put(`${prefix}720p/seg_00000.ts`, body);
}

async function seedVideo(
  ctx: Ctx,
  title: string,
  status: 'published' | 'needs_review' = 'published',
) {
  const videoId = core.newId(START);
  const versionId = core.newId(START);
  const hlsPrefix = `videos/${videoId}/versions/${versionId}/hls/`;
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title,
    sourceKey: `videos/${videoId}/versions/${versionId}/source/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ctx.admin.user.id,
    at: START,
  });
  await env.DB.prepare(
    `UPDATE video_versions SET status = 'ready', hls_prefix = ?, duration_ms = ? WHERE id = ?`,
  )
    .bind(hlsPrefix, 90_000, versionId)
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = ?, published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(
      status,
      status === 'published' ? versionId : null,
      status === 'published' ? START : null,
      videoId,
    )
    .run();
  await putHls(hlsPrefix, `SEG-${title}`);
  return { videoId, versionId, hlsPrefix };
}

async function sign(claims: Omit<core.GrantClaims, 'exp'> & { exp?: number }): Promise<string> {
  return core.signGrant({ exp: START + 60_000, ...claims }, SECRET);
}

async function openRoom(
  ctx: Ctx,
  videoId: string,
  room: { revokedAt?: number; expiresAt?: number | null } = {},
) {
  const viewerId = core.newId(START);
  const { tokenHash } = await core.newShareToken();
  const shareId = await shares.createScreening(db, {
    tokenHash,
    createdBy: ctx.member.user.id,
    title: 'Screening room',
    expiresAt: room.expiresAt === undefined ? START + 86_400_000 : room.expiresAt,
    createdAt: START,
    videoIds: [videoId],
    recipients: ['jane@client.com'],
    audits: [],
  });
  if (room.revokedAt !== undefined) {
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(room.revokedAt, shareId)
      .run();
  }
  await db.insert(schema.viewers).values({
    id: viewerId,
    shareId,
    email: 'jane@client.com',
    domain: 'client.com',
    origin: 'invited',
    firstVerifiedAt: START,
    lastSeenAt: START,
  });
  return { viewerId, shareId };
}

type Action = 'play.manifest' | 'play.segment';

function routes(grant: string): { action: Action; path: string; kind: string }[] {
  return [
    { action: 'play.manifest', kind: 'master', path: `/api/play/${grant}/master.m3u8` },
    { action: 'play.manifest', kind: 'rendition', path: `/api/play/${grant}/720p/index.m3u8` },
    { action: 'play.segment', kind: 'segment', path: `/api/play/${grant}/720p/seg_00000.ts` },
  ];
}

async function expectDecision(
  app: Ctx['app'],
  grant: string,
  status: number,
  facts: Record<string, unknown>,
) {
  for (const route of routes(grant)) {
    decisions.mockClear();
    const res = await app.request(`${ORIGIN}${route.path}`);
    expect.soft(res.status, route.kind).toBe(status);
    expect.soft(decisions, `${route.kind} did not ask decideAccess`).toHaveBeenCalledOnce();
    expect.soft(decisions.mock.calls[0]?.[0], route.kind).toMatchObject({
      action: route.action,
      ...facts,
    });
    const decision = decisions.mock.results[0]?.value as core.AccessDecision | undefined;
    expect
      .soft(decision?.status ?? 200, `${route.kind} status came from decideAccess`)
      .toBe(status);
    if (res.status === 403) {
      expect.soft(await res.json(), route.kind).toEqual({
        error: { code: 'forbidden', message: 'Playback is no longer available' },
      });
    }
    if (res.status === 200 && route.kind === 'segment') {
      expect.soft(new TextDecoder().decode(await res.arrayBuffer()), route.kind).toContain('SEG-');
    }
  }
}

describe('playback bytes decided by decideAccess', () => {
  it('denies another tenant on the master, the rendition, and the segment', async () => {
    const ctx = await setup();
    const home = await seedVideo(ctx, 'Home');
    const other = await seedVideo(ctx, 'Other');
    // The signed version belongs to the other video. The bytes sit on the grant's key,
    // which is what the segment route reads when it never loads the row.
    await putHls(`videos/${home.videoId}/versions/${other.versionId}/hls/`, 'SEG-other-tenant');
    const grant = await sign({
      sub: `user:${ctx.member.user.id}`,
      videoId: home.videoId,
      versionId: other.versionId,
    });
    await expectDecision(ctx.app, grant, 403, {
      tenantId: home.videoId,
      resourceTenant: other.videoId,
      caller: { kind: 'staff', id: ctx.member.user.id, role: 'member' },
    });
    expect(decisions.mock.results.at(-1)?.value).toMatchObject({
      outcome: 'forbidden',
      step: 'tenant',
      status: 403,
    });
  });

  it('denies a revoked share on the master, the rendition, and the segment', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Revoked');
    const room = await openRoom(ctx, video.videoId, { revokedAt: START });
    const grant = await sign({
      sub: `viewer:${room.viewerId}`,
      shareId: room.shareId,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    await expectDecision(ctx.app, grant, 403, {
      lifecycle: 'segment-revoked',
      tenantId: video.videoId,
      resourceTenant: video.videoId,
      caller: { kind: 'viewer', id: room.viewerId },
    });
  });

  it('denies an expired room on the master, the rendition, and the segment', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Expired');
    const room = await openRoom(ctx, video.videoId, { expiresAt: START - 1 });
    const grant = await sign({
      sub: `viewer:${room.viewerId}`,
      shareId: room.shareId,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    await expectDecision(ctx.app, grant, 403, {
      lifecycle: 'segment-revoked',
      tenantId: video.videoId,
      resourceTenant: video.videoId,
      caller: { kind: 'viewer', id: room.viewerId },
    });
  });

  it('denies an admin preview when the caller is not an admin', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Unpublished', 'needs_review');
    const grant = await sign({
      sub: `user:${ctx.member.user.id}`,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    await expectDecision(ctx.app, grant, 403, {
      lifecycle: 'segment-revoked',
      adminPreview: false,
      published: false,
      caller: { kind: 'staff', id: ctx.member.user.id, role: 'member' },
    });
  });

  it('denies a revoked share before it reports an illegal rendition or segment name', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Shape');
    const room = await openRoom(ctx, video.videoId, { revokedAt: START });
    const grant = await sign({
      sub: `viewer:${room.viewerId}`,
      shareId: room.shareId,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    for (const path of [
      `/api/play/${grant}/nope/index.m3u8`,
      `/api/play/${grant}/720p/not-a-segment.ts`,
    ]) {
      decisions.mockClear();
      const res = await ctx.app.request(`${ORIGIN}${path}`);
      expect.soft(res.status, path).toBe(403);
      expect.soft(decisions, path).toHaveBeenCalledOnce();
      expect.soft(decisions.mock.calls[0]?.[0], path).toMatchObject({
        lifecycle: 'segment-revoked',
        inputValid: false,
      });
      expect.soft(decisions.mock.results[0]?.value, path).toMatchObject({
        outcome: 'forbidden',
        status: 403,
      });
    }
  });

  it('allows a published video for the staff member who holds the grant', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Published');
    const grant = await sign({
      sub: `user:${ctx.member.user.id}`,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    await expectDecision(ctx.app, grant, 200, {
      lifecycle: 'active',
      adminPreview: false,
      published: true,
      tenantId: video.videoId,
      resourceTenant: video.videoId,
      caller: { kind: 'staff', id: ctx.member.user.id, role: 'member' },
    });
  });

  it('allows an admin to preview an unpublished version', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Preview', 'needs_review');
    const grant = await sign({
      sub: `user:${ctx.admin.user.id}`,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    await expectDecision(ctx.app, grant, 200, {
      lifecycle: 'active',
      adminPreview: true,
      published: false,
      deleted: false,
      caller: { kind: 'staff', id: ctx.admin.user.id, role: 'admin' },
    });
  });

  it('allows a viewer of a live room', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Live');
    const room = await openRoom(ctx, video.videoId);
    const grant = await sign({
      sub: `viewer:${room.viewerId}`,
      shareId: room.shareId,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    await expectDecision(ctx.app, grant, 200, {
      lifecycle: 'active',
      tenantId: video.videoId,
      resourceTenant: video.videoId,
      caller: { kind: 'viewer', id: room.viewerId },
    });
  });

  it('keeps 400 for an illegal name while access still holds', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Shape-ok');
    const grant = await sign({
      sub: `user:${ctx.member.user.id}`,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    const cases = [
      { path: `/api/play/${grant}/nope/index.m3u8`, message: 'Invalid rendition' },
      { path: `/api/play/${grant}/720p/not-a-segment.ts`, message: 'Invalid segment path' },
    ];
    for (const item of cases) {
      decisions.mockClear();
      const res = await ctx.app.request(`${ORIGIN}${item.path}`);
      expect.soft(res.status, item.path).toBe(400);
      expect.soft(decisions, item.path).toHaveBeenCalledOnce();
      expect.soft(decisions.mock.calls[0]?.[0], item.path).toMatchObject({
        lifecycle: 'active',
        inputValid: false,
      });
      expect.soft(decisions.mock.results[0]?.value, item.path).toMatchObject({
        outcome: 'invalid',
        status: 400,
      });
      expect.soft(await res.json(), item.path).toEqual({
        error: { code: 'validation', message: item.message },
      });
    }
  });

  it('keeps 404 when the published HLS prefix does not match the grant', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Prefix');
    await env.DB.prepare('UPDATE video_versions SET hls_prefix = ? WHERE id = ?')
      .bind(`videos/${video.videoId}/versions/${video.versionId}/moved/`, video.versionId)
      .run();
    const grant = await sign({
      sub: `user:${ctx.member.user.id}`,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    for (const route of routes(grant)) {
      decisions.mockClear();
      const res = await ctx.app.request(`${ORIGIN}${route.path}`);
      expect.soft(res.status, route.kind).toBe(404);
      expect.soft(decisions, route.kind).toHaveBeenCalledOnce();
      expect.soft(decisions.mock.calls[0]?.[0], route.kind).toMatchObject({
        action: route.action,
        lifecycle: 'active',
        adminPreview: false,
        prefixMatches: false,
      });
      expect.soft(decisions.mock.results[0]?.value, route.kind).toMatchObject({
        outcome: 'not_found',
        status: 404,
        step: 'prefix',
      });
    }
  });

  it('keeps the bad-grant 403 on the signature check', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, 'Signature');
    const grant = await sign({
      sub: `user:${ctx.member.user.id}`,
      videoId: video.videoId,
      versionId: video.versionId,
    });
    decisions.mockClear();
    const res = await ctx.app.request(`${ORIGIN}/api/play/${grant}tampered/master.m3u8`);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: 'forbidden', message: 'Invalid or expired playback grant' },
    });
    expect(decisions).not.toHaveBeenCalled();
  });
});
