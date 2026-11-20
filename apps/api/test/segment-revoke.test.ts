import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId, newShareToken, signGrant, verifyGrant } from '@vision/core';
import { createDb, library, privacy, shares, users, videos, viewers } from '@vision/db';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

/**
 * SEGMENT-REVOKE. A grant that still verifies must not fetch a segment after access is withdrawn.
 * On the base commit the segment route does not re-check, so these denial assertions fail with 200.
 * Manifests already refuse most of the same changes; the domain lock is the one they still serve.
 * Addresses and titles are synthetic.
 */

const START = 1_700_000_000_000;
const MIN = 60_000;
const DAY = 86_400_000;
const db = createDb(env.DB);
const clock = { t: START, now: () => clock.t };
const COOKIE = '__Host-vision_viewer';
const DENIED = {
  error: { code: 'forbidden', message: 'Invalid or expired playback grant' },
};

const MASTER =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720\n720p/index.m3u8\n';
const RENDITION =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.000,\nseg_00000.ts\n#EXT-X-ENDLIST\n';

beforeEach(async () => {
  clock.t = START;
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'notifications',
      'audit_log',
      'dev_outbox',
      'rate_limits',
      'otp_challenges',
      'view_events',
      'view_stats',
      'viewer_sessions',
      'assumption_entries',
      'calculator_opens',
      'champion_briefs',
      'buyer_content_clock',
      'proof_bindings',
      'problem_templates',
      'share_questions',
      'viewers',
      'share_recipients',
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

async function setup() {
  const deps = testDeps({ clock });
  const creator =
    (await users.findByEmail(db, 'sender.name@mantu.com')) ??
    (await users.create(db, {
      email: 'sender.name@mantu.com',
      name: 'Sender Name',
      role: 'member',
      createdAt: START,
    }));
  return { deps, app: testApp(deps), creator };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function seedVideo(ctx: Ctx) {
  const videoId = newId(START);
  const versionId = newId(START);
  const hlsPrefix = `videos/${videoId}/versions/${versionId}/hls/`;
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: 'Synthetic reel',
    sourceKey: `videos/${videoId}/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ctx.creator.id,
    at: START,
  });
  await env.DB.prepare(
    `UPDATE video_versions SET status = 'ready', hls_prefix = ?, duration_ms = ? WHERE id = ?`,
  )
    .bind(hlsPrefix, 90_000, versionId)
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = 'published', section = 'customers', published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(versionId, START, videoId)
    .run();
  await env.BUCKET.put(`${hlsPrefix}master.m3u8`, MASTER);
  await env.BUCKET.put(`${hlsPrefix}720p/index.m3u8`, RENDITION);
  await env.BUCKET.put(`${hlsPrefix}720p/seg_00000.ts`, 'SEG-synthetic-000000');
  return { videoId, versionId, hlsPrefix };
}

async function seedShare(
  ctx: Ctx,
  videoIds: string[],
  o: { recipients?: string[]; expiresAt?: number | null; domainLock?: string[] | null } = {},
) {
  const { token, tokenHash } = await newShareToken();
  const id = await shares.createScreening(db, {
    tokenHash,
    createdBy: ctx.creator.id,
    title: 'Synthetic screening',
    message: 'Synthetic note',
    expiresAt: o.expiresAt === undefined ? START + 30 * DAY : o.expiresAt,
    domainLock: o.domainLock === undefined ? null : o.domainLock,
    createdAt: START,
    videoIds,
    recipients: o.recipients ?? [],
    audits: [],
  });
  return { id, token };
}

const IP = '203.0.113.7';

function req(
  ctx: Ctx,
  method: 'GET' | 'POST',
  token: string,
  path: string,
  o: { json?: unknown; cookie?: string } = {},
) {
  return ctx.app.request(`${ORIGIN}/api/public/s/${token}${path}`, {
    method,
    headers: {
      ...(method === 'POST' ? csrfHeaders : {}),
      ...(o.json === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(o.cookie ? { Cookie: o.cookie } : {}),
      'CF-Connecting-IP': IP,
    },
    ...(o.json === undefined ? {} : { body: JSON.stringify(o.json) }),
  });
}

async function latestCode(email: string): Promise<string> {
  const { results } = await env.DB.prepare(
    'SELECT text FROM dev_outbox WHERE to_email = ? ORDER BY rowid DESC LIMIT 1',
  )
    .bind(email)
    .all<{ text: string }>();
  const code = /\b(\d{6})\b/.exec(results[0]?.text ?? '')?.[1];
  if (!code) throw new Error(`no code mailed to ${email}`);
  return code;
}

function cookieOf(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  const m = new RegExp(`${COOKIE}=([^;]*)`).exec(set);
  if (!m?.[1]) throw new Error('no viewer cookie');
  return `${COOKIE}=${m[1]}`;
}

async function verifyAs(ctx: Ctx, token: string, email: string) {
  expect((await req(ctx, 'POST', token, '/otp/request', { json: { email } })).status).toBe(202);
  const res = await req(ctx, 'POST', token, '/otp/verify', {
    json: { email, code: await latestCode(email) },
  });
  expect(res.status).toBe(200);
  return cookieOf(res);
}

async function openViewer(ctx: Ctx, token: string, videoId: string, email: string) {
  const cookie = await verifyAs(ctx, token, email);
  const res = await req(ctx, 'POST', token, `/videos/${videoId}/playback-grant`, { cookie });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { grant: string };
  return { grant: body.grant, cookie };
}

async function staffGrant(ctx: Ctx, cookie: string, videoId: string) {
  const res = await call(ctx.app, 'POST', `/api/videos/${videoId}/playback-grant`, { cookie });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { grant: string };
  return body.grant;
}

const play = (ctx: Ctx, path: string, headers: Record<string, string> = {}) =>
  ctx.app.request(`${ORIGIN}${path}`, { headers });

const seg = (grant: string) => `/api/play/${grant}/720p/seg_00000.ts`;
const master = (grant: string) => `/api/play/${grant}/master.m3u8`;
const rendition = (grant: string) => `/api/play/${grant}/720p/index.m3u8`;

async function statuses(ctx: Ctx, grant: string) {
  const paths = { segment: seg(grant), master: master(grant), rendition: rendition(grant) };
  const responses = {} as Record<keyof typeof paths, Response>;
  const status = {} as Record<keyof typeof paths, number>;
  for (const name of Object.keys(paths) as (keyof typeof paths)[]) {
    responses[name] = await play(ctx, paths[name]);
    status[name] = responses[name].status;
  }
  return { responses, status };
}

/** The grant still verifies. Segment, master, and rendition are the one refusal. */
async function expectRefused(ctx: Ctx, grant: string) {
  expect(
    await verifyGrant(grant, env.PLAYBACK_SECRET, clock.t),
    'grant signature and exp are still valid',
  ).not.toBeNull();
  const got = await statuses(ctx, grant);
  expect(got.status, 'segment and both manifests').toEqual({
    segment: 403,
    master: 403,
    rendition: 403,
  });
  for (const res of Object.values(got.responses)) {
    expect(await res.json()).toEqual(DENIED);
    expect(res.headers.get('cache-control')).toBe('no-store');
  }
}

describe('segment access is re-checked while the grant is unexpired', () => {
  it('serves a live segment with a private one-minute cache and a no-store manifest', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { recipients: ['ada@buyer.test'] });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    const segment = await play(ctx, seg(grant));
    const playlist = await play(ctx, master(grant));
    expect(segment.status).toBe(200);
    expect(segment.headers.get('content-type')).toBe('video/mp2t');
    expect(segment.headers.get('cache-control')).toBe('private, max-age=60');
    expect(new TextDecoder().decode(await segment.arrayBuffer())).toBe('SEG-synthetic-000000');
    expect(playlist.status).toBe(200);
    expect(playlist.headers.get('cache-control')).toBe('private, no-store');
  });

  it('refuses playback after that viewer is removed and still serves the other viewer', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], {
      recipients: ['ada@buyer.test', 'bea@buyer.test'],
    });
    const ada = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    const bea = await openViewer(ctx, share.token, v.videoId, 'bea@buyer.test');
    expect((await play(ctx, seg(bea.grant))).status).toBe(200);
    const row = await env.DB.prepare('SELECT id FROM viewers WHERE share_id = ? AND email = ?')
      .bind(share.id, 'ada@buyer.test')
      .first<{ id: string }>();
    if (!row) throw new Error('viewer missing');
    await env.DB.prepare('DELETE FROM viewer_sessions WHERE viewer_id = ?').bind(row.id).run();
    await env.DB.prepare('DELETE FROM viewers WHERE id = ?').bind(row.id).run();
    await expectRefused(ctx, ada.grant);
    expect((await play(ctx, seg(bea.grant))).status).toBe(200);
  });

  it('refuses playback after the share expires while the grant itself is unexpired', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], {
      recipients: ['ada@buyer.test'],
      expiresAt: START + 10 * MIN,
    });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    const claims = await verifyGrant(grant, env.PLAYBACK_SECRET, START);
    if (!claims) throw new Error('grant did not verify');
    const longLived = await signGrant({ ...claims, exp: START + DAY }, env.PLAYBACK_SECRET);
    clock.t = START + 10 * MIN - 1;
    expect((await play(ctx, seg(longLived))).status).toBe(200);
    clock.t = START + 10 * MIN;
    await expectRefused(ctx, longLived);
  });

  it('refuses playback after the screening room is closed', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { recipients: ['ada@buyer.test'] });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    expect((await play(ctx, seg(grant))).status).toBe(200);
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START, share.id)
      .run();
    await expectRefused(ctx, grant);
    const ranged = await play(ctx, seg(grant), { Range: 'bytes=0-3' });
    expect(ranged.status).toBe(403);
    expect(await ranged.json()).toEqual(DENIED);
    expect(ranged.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses playback after the video is archived for a viewer', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { recipients: ['ada@buyer.test'] });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    await env.DB.prepare(`UPDATE videos SET status = 'archived', archived_at = ? WHERE id = ?`)
      .bind(START, v.videoId)
      .run();
    await expectRefused(ctx, grant);
  });

  it('refuses playback after the video is archived for a member', async () => {
    const ctx = await setup();
    const member = await signedIn(ctx.deps, 'member');
    const v = await seedVideo(ctx);
    const grant = await staffGrant(ctx, member.cookie, v.videoId);
    await env.DB.prepare(`UPDATE videos SET status = 'archived', archived_at = ? WHERE id = ?`)
      .bind(START, v.videoId)
      .run();
    await expectRefused(ctx, grant);
  });

  it('refuses playback after the video is deleted for a viewer', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { recipients: ['ada@buyer.test'] });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    await env.DB.prepare(`UPDATE videos SET status = 'deleted' WHERE id = ?`).bind(v.videoId).run();
    await expectRefused(ctx, grant);
  });

  it('refuses playback after the video is deleted for an admin', async () => {
    const ctx = await setup();
    const admin = await signedIn(ctx.deps, 'admin');
    const v = await seedVideo(ctx);
    const grant = await staffGrant(ctx, admin.cookie, v.videoId);
    await env.DB.prepare(`UPDATE videos SET status = 'deleted' WHERE id = ?`).bind(v.videoId).run();
    await expectRefused(ctx, grant);
  });

  it('keeps serving an admin preview after the video is archived', async () => {
    const ctx = await setup();
    const admin = await signedIn(ctx.deps, 'admin');
    const v = await seedVideo(ctx);
    const grant = await staffGrant(ctx, admin.cookie, v.videoId);
    await env.DB.prepare(`UPDATE videos SET status = 'archived', archived_at = ? WHERE id = ?`)
      .bind(START, v.videoId)
      .run();
    const got = await statuses(ctx, grant);
    expect(got.status).toEqual({ segment: 200, master: 200, rendition: 200 });
    expect(got.responses.segment.headers.get('cache-control')).toBe('private, max-age=60');
    expect(got.responses.master.headers.get('cache-control')).toBe('private, no-store');
  });

  it('refuses the segment and both manifests after the domain lock drops the viewer', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], {
      recipients: [],
      domainLock: ['buyer.test'],
    });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    expect((await play(ctx, seg(grant))).status).toBe(200);
    await env.DB.prepare('UPDATE shares SET domain_lock = ? WHERE id = ?')
      .bind(JSON.stringify(['other.test']), share.id)
      .run();
    await expectRefused(ctx, grant);
    await env.DB.prepare(
      'INSERT INTO share_recipients (share_id, email, invited_at) VALUES (?, ?, ?)',
    )
      .bind(share.id, 'ada@buyer.test', START)
      .run();
    expect((await play(ctx, seg(grant))).status).toBe(200);
    expect((await play(ctx, master(grant))).status).toBe(200);
  });

  it('refuses playback after the staff account is disabled', async () => {
    const ctx = await setup();
    const member = await signedIn(ctx.deps, 'member');
    const v = await seedVideo(ctx);
    const grant = await staffGrant(ctx, member.cookie, v.videoId);
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(START, member.user.id)
      .run();
    await expectRefused(ctx, grant);
  });

  it('measures the indexed access lookup added to a segment', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { recipients: ['ada@buyer.test'] });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    const claims = await verifyGrant(grant, env.PLAYBACK_SECRET, clock.t);
    if (!claims?.shareId) throw new Error('viewer grant missing');
    const viewerId = claims.sub.split(':')[1];
    if (!viewerId) throw new Error('viewer id missing');
    const samples: number[] = [];
    for (let i = 0; i < 50; i++) {
      const started = performance.now();
      const published = await library.findPublished(db, claims.videoId);
      const access = await viewers.grantContext(db, {
        shareId: claims.shareId,
        viewerId,
        videoId: claims.videoId,
      });
      samples.push(performance.now() - started);
      if (!published || !access) throw new Error('lookup missed');
    }
    samples.sort((a, b) => a - b);
    const median = samples[25] ?? Number.POSITIVE_INFINITY;
    // Local D1. This is the two primary-key reads a segment now pays, not a production latency promise.
    console.info(
      `segment-revoke access lookup median ${median.toFixed(3)} ms over 50 calls (findPublished + grantContext)`,
    );
    expect(median).toBeLessThan(30);
  });

  it('refuses playback after the share no longer lists the video', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { recipients: ['ada@buyer.test'] });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    await env.DB.prepare('DELETE FROM share_items WHERE share_id = ? AND video_id = ?')
      .bind(share.id, v.videoId)
      .run();
    await expectRefused(ctx, grant);
  });

  it('refuses the removed video while the share still lists another', async () => {
    const ctx = await setup();
    const kept = await seedVideo(ctx);
    const dropped = await seedVideo(ctx);
    const share = await seedShare(ctx, [kept.videoId, dropped.videoId], {
      recipients: ['ada@buyer.test'],
    });
    const { grant: droppedGrant } = await openViewer(
      ctx,
      share.token,
      dropped.videoId,
      'ada@buyer.test',
    );
    const { grant: keptGrant } = await openViewer(ctx, share.token, kept.videoId, 'ada@buyer.test');
    expect((await play(ctx, seg(droppedGrant))).status).toBe(200);
    expect((await play(ctx, seg(keptGrant))).status).toBe(200);
    await env.DB.prepare('DELETE FROM share_items WHERE share_id = ? AND video_id = ?')
      .bind(share.id, dropped.videoId)
      .run();
    await expectRefused(ctx, droppedGrant);
    expect((await play(ctx, seg(keptGrant))).status).toBe(200);
    expect((await play(ctx, master(keptGrant))).status).toBe(200);
  });

  it('refuses a grant that names a share the viewer does not belong to', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx);
    const shareA = await seedShare(ctx, [video.videoId], { recipients: ['ada@buyer.test'] });
    const shareB = await seedShare(ctx, [video.videoId], { recipients: ['bea@buyer.test'] });
    const { grant } = await openViewer(ctx, shareA.token, video.videoId, 'ada@buyer.test');
    const claims = await verifyGrant(grant, env.PLAYBACK_SECRET, clock.t);
    if (!claims?.shareId) throw new Error('viewer grant missing');
    const viewerId = claims.sub.split(':')[1];
    if (!viewerId) throw new Error('viewer id missing');
    const crossed = await signGrant(
      { ...claims, shareId: shareB.id, exp: START + DAY },
      env.PLAYBACK_SECRET,
    );
    expect(
      await viewers.grantContext(db, {
        shareId: shareB.id,
        viewerId,
        videoId: video.videoId,
      }),
    ).toBeNull();
    await expectRefused(ctx, crossed);
  });

  it('refuses a segment after the viewer is erased, with no domain lock', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { recipients: ['ada@buyer.test'] });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    expect((await play(ctx, seg(grant))).status).toBe(200);
    const erased = await privacy.erase(db, 'ada@buyer.test', {
      actorType: 'user',
      actorId: ctx.creator.id,
      action: 'privacy.erase',
      at: clock.t,
      metadata: { viewers: 1 },
    });
    expect(erased).toBe(1);
    await expectRefused(ctx, grant);
  });

  it('refuses both erased viewers, including erased:<id>, and still serves a third', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], {
      recipients: ['ada@buyer.test', 'bea@buyer.test', 'cy@buyer.test'],
    });
    const ada = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    const bea = await openViewer(ctx, share.token, v.videoId, 'bea@buyer.test');
    const cy = await openViewer(ctx, share.token, v.videoId, 'cy@buyer.test');
    expect((await play(ctx, seg(ada.grant))).status).toBe(200);
    expect((await play(ctx, seg(bea.grant))).status).toBe(200);
    expect((await play(ctx, seg(cy.grant))).status).toBe(200);
    const audit = {
      actorType: 'user' as const,
      actorId: ctx.creator.id,
      action: 'privacy.erase',
      at: clock.t,
      metadata: { viewers: 1 },
    };
    expect(await privacy.erase(db, 'ada@buyer.test', audit)).toBe(1);
    expect(await privacy.erase(db, 'bea@buyer.test', audit)).toBe(1);
    const { results } = await env.DB.prepare('SELECT email FROM viewers WHERE share_id = ?')
      .bind(share.id)
      .all<{ email: string }>();
    const emails = results.map((row) => row.email);
    expect(emails.filter((email) => email === 'erased')).toEqual(['erased']);
    expect(emails.filter((email) => email.startsWith('erased:'))).toHaveLength(1);
    expect(emails).toContain('cy@buyer.test');
    await expectRefused(ctx, ada.grant);
    await expectRefused(ctx, bea.grant);
    expect((await play(ctx, seg(cy.grant))).status).toBe(200);
    expect((await play(ctx, master(cy.grant))).status).toBe(200);
  });

  it('refuses a malformed segment path with the same denial after access is withdrawn', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const share = await seedShare(ctx, [v.videoId], { recipients: ['ada@buyer.test'] });
    const { grant } = await openViewer(ctx, share.token, v.videoId, 'ada@buyer.test');
    const malformed = `/api/play/${grant}/nope/not-a-segment`;
    const before = await play(ctx, malformed);
    expect(before.status).toBe(400);
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START, share.id)
      .run();
    const after = await play(ctx, malformed);
    expect(after.status).toBe(403);
    expect(await after.json()).toEqual(DENIED);
    expect(after.headers.get('cache-control')).toBe('no-store');
    const valid = await play(ctx, seg(grant));
    expect(valid.status).toBe(403);
    expect(await valid.json()).toEqual(DENIED);
    expect(valid.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses an admin preview after that admin is disabled', async () => {
    const ctx = await setup();
    const admin = await signedIn(ctx.deps, 'admin');
    const v = await seedVideo(ctx);
    const grant = await staffGrant(ctx, admin.cookie, v.videoId);
    await env.DB.prepare(`UPDATE videos SET status = 'archived', archived_at = ? WHERE id = ?`)
      .bind(START, v.videoId)
      .run();
    expect((await play(ctx, seg(grant))).status).toBe(200);
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(START, admin.user.id)
      .run();
    await expectRefused(ctx, grant);
  });
});
