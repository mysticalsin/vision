import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId, signGrant } from '@vision/core';
import { createDb, schema, shares, users, videos } from '@vision/db';
import { call, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

const START = 1_700_000_000_000;
const db = createDb(env.DB);

beforeEach(async () => {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'viewers',
      'share_items',
      'shares',
      'video_analysis',
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  ]);
});

async function publishedVideo(ownerId: string) {
  const videoId = newId(START);
  const versionId = newId(START);
  const hlsPrefix = `videos/${videoId}/versions/${versionId}/hls/`;
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: 'Segment access',
    sourceKey: `${hlsPrefix}source.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ownerId,
    at: START,
  });
  await env.DB.prepare(
    `UPDATE video_versions SET status = 'ready', hls_prefix = ?, duration_ms = 90000 WHERE id = ?`,
  )
    .bind(hlsPrefix, versionId)
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = 'published', published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(versionId, START, videoId)
    .run();
  const segmentKey = `${hlsPrefix}720p/seg_00000.ts`;
  await env.BUCKET.put(segmentKey, 'SEG-0123456789');
  return { videoId, versionId, segmentKey };
}

async function play(grant: string, path: string) {
  const app = testApp(testDeps({ clock: { now: () => START } }));
  const res = await app.request(`${ORIGIN}/api/play/${grant}/${path}`);
  const body = res.headers.get('content-type')?.includes('json')
    ? ((await res.json()) as { error?: { message?: string } })
    : null;
  return { status: res.status, message: body?.error?.message };
}

const segment = (grant: string) => play(grant, '720p/seg_00000.ts');
const manifest = (grant: string) => play(grant, 'master.m3u8');

describe('segment access after the grant was issued', () => {
  it('forbids a segment after the screening is revoked, before the file is read', async () => {
    const owner = await users.create(db, {
      email: 'owner@mantu.com',
      role: 'member',
      createdAt: START,
    });
    const video = await publishedVideo(owner.id);
    const share = await shares.create(db, {
      tokenHash: `hash-${video.videoId}`,
      createdBy: owner.id,
      expiresAt: null,
      createdAt: START,
    });
    await db
      .insert(schema.shareItems)
      .values({ shareId: share.id, videoId: video.videoId, position: 0 });
    const viewerId = newId(START);
    await db.insert(schema.viewers).values({
      id: viewerId,
      shareId: share.id,
      email: 'buyer@acme.test',
      domain: 'acme.test',
      origin: 'invited',
      firstVerifiedAt: START,
      lastSeenAt: START,
    });
    const grant = await signGrant(
      {
        sub: `viewer:${viewerId}`,
        videoId: video.videoId,
        versionId: video.versionId,
        shareId: share.id,
        exp: START + 300_000,
      },
      env.PLAYBACK_SECRET,
    );

    expect((await segment(grant)).status).toBe(200);
    await env.BUCKET.put(
      `videos/${video.videoId}/versions/${video.versionId}/hls/master.m3u8`,
      '#EXTM3U\n720p/index.m3u8\n',
    );
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START, share.id)
      .run();
    // The manifest and the segment both ask `assertPlaybackSubject`. A copy that still allowed
    // playback would serve this master, or the segment bytes, instead of refusing both.
    const whilePresent = await Promise.all([manifest(grant), segment(grant)]);
    expect(whilePresent[0]).toEqual(whilePresent[1]);
    expect(whilePresent[1]).toEqual({ status: 403, message: 'Playback is no longer available' });
    await env.BUCKET.delete(video.segmentKey);
    const after = await segment(grant);
    expect(after.status).toBe(403);
    expect(after.message).toBe('Playback is no longer available');
  });

  it('forbids a segment after the screening expires', async () => {
    const owner = await users.create(db, {
      email: 'owner-exp@mantu.com',
      role: 'member',
      createdAt: START,
    });
    const video = await publishedVideo(owner.id);
    const share = await shares.create(db, {
      tokenHash: `hash-exp-${video.videoId}`,
      createdBy: owner.id,
      expiresAt: START + 60_000,
      createdAt: START,
    });
    await db
      .insert(schema.shareItems)
      .values({ shareId: share.id, videoId: video.videoId, position: 0 });
    const viewerId = newId(START + 1);
    await db.insert(schema.viewers).values({
      id: viewerId,
      shareId: share.id,
      email: 'buyer@acme.test',
      domain: 'acme.test',
      origin: 'invited',
      firstVerifiedAt: START,
      lastSeenAt: START,
    });
    const grant = await signGrant(
      {
        sub: `viewer:${viewerId}`,
        videoId: video.videoId,
        versionId: video.versionId,
        shareId: share.id,
        exp: START + 300_000,
      },
      env.PLAYBACK_SECRET,
    );
    await env.DB.prepare('UPDATE shares SET expires_at = ? WHERE id = ?')
      .bind(START, share.id)
      .run();
    const after = await segment(grant);
    expect(after.status).toBe(403);
    expect(after.message).toBe('Playback is no longer available');
  });

  it('forbids a segment after the staff account is disabled', async () => {
    const deps = testDeps({ clock: { now: () => START } });
    const app = testApp(deps);
    const member = await signedIn(deps, 'member');
    const video = await publishedVideo(member.user.id);
    const issued = await call(app, 'POST', `/api/videos/${video.videoId}/playback-grant`, {
      cookie: member.cookie,
    });
    expect(issued.status).toBe(200);
    const { grant } = (await issued.json()) as { grant: string };
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(START, member.user.id)
      .run();
    const after = await segment(grant);
    expect(after.status).toBe(403);
    expect(after.message).toBe('Playback is no longer available');
  });
});
