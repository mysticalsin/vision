import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newId, newShareToken } from '@vision/core';
import { createDb, videos, viewers } from '@vision/db';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

/**
 * LX-1. A buyer link created while a story is external must stop showing it once the audience is
 * internal, at view time, on every public path. The denial matches a video the link does not
 * contain (not-found). It is not a 403, and it carries no title, duration, caption or picture.
 * Cache-Control matches an unknown share token: nothing is stored.
 * A signed-in member still sees the story in the library. A new link is still refused.
 */

const START = 1_700_000_000_000;
const db = createDb(env.DB);
const clock = { t: START, now: () => clock.t };
const COOKIE = '__Host-vision_viewer';
const HIDDEN = 'Internal only briefing LX1';
const KEPT = 'External walkthrough LX1';
const CHAPTER = 'LX1 hidden chapter';
const TRANSCRIPT = 'LX1 hidden transcript line';
const POSTER = 'POSTER-LX1-HIDDEN';
const SEGMENT = 'SEG-LX1-HIDDEN';
const MASTER =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480\n480p/index.m3u8\n';
const RENDITION =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.000,\nseg_00000.ts\n#EXT-X-ENDLIST\n';

beforeEach(async () => {
  clock.t = START;
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'viewer_consents',
      'share_questions',
      'video_rights',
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
  const app = testApp(deps);
  const admin = await signedIn(deps, 'admin');
  const member = await signedIn(deps, 'member');
  return { deps, app, admin, member };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function seedVideo(
  ctx: Ctx,
  title: string,
  marker: { poster: string; segment: string; chapter?: string; transcript?: string },
) {
  const videoId = newId(START);
  const versionId = newId(START);
  const hlsPrefix = `videos/${videoId}/versions/${versionId}/hls/`;
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title,
    sourceKey: `videos/${videoId}/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ctx.admin.user.id,
    at: START,
  });
  await env.DB.prepare(
    `UPDATE video_versions SET status = 'ready', hls_prefix = ?, poster_key = ?, duration_ms = ? WHERE id = ?`,
  )
    .bind(hlsPrefix, `posters/${videoId}.jpg`, 90_000, versionId)
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = 'published', section = 'anonymised', published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(versionId, START, videoId)
    .run();
  await env.DB.prepare(
    `INSERT INTO video_analysis (version_id, transcript, chapters, summary, created_at) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(
      versionId,
      JSON.stringify([
        { startMs: 0, endMs: 1000, text: marker.transcript ?? 'Kept transcript line' },
      ]),
      JSON.stringify([{ startMs: 0, title: marker.chapter ?? 'Kept chapter' }]),
      'Synthetic summary',
      START,
    )
    .run();
  await env.BUCKET.put(`posters/${videoId}.jpg`, marker.poster);
  await env.BUCKET.put(`${hlsPrefix}master.m3u8`, MASTER);
  await env.BUCKET.put(`${hlsPrefix}480p/index.m3u8`, RENDITION);
  await env.BUCKET.put(`${hlsPrefix}480p/seg_00000.ts`, marker.segment);
  return { videoId, versionId };
}

const rightsBody = (audience: 'internal' | 'external' | 'named_client' | null) => ({
  status: audience === null ? 'unreviewed' : 'illustrative',
  audience,
  channels: [],
  evidenceSource: null,
  evidenceDate: null,
  caveats: null,
  approvedVersionId: null,
  reviewDueAt: null,
  expiresAt: null,
  ownerRole: null,
});

function putRights(ctx: Ctx, videoId: string, audience: 'internal' | 'external' | 'named_client') {
  return call(ctx.app, 'PUT', `/api/admin/videos/${videoId}/rights`, {
    cookie: ctx.admin.cookie,
    json: rightsBody(audience),
  });
}

async function createShare(ctx: Ctx, videoIds: string[]) {
  const res = await call(ctx.app, 'POST', '/api/shares', {
    cookie: ctx.member.cookie,
    json: {
      videoIds,
      recipients: [],
      expiry: { kind: 'days', days: 30 },
      title: 'LX1 screening',
      message: 'A note for the buyer',
      watermark: false,
    },
  });
  const body = (await res.json()) as {
    id?: string;
    url?: string;
    error?: { details?: { rightsBlocked?: { videoId: string; reason: string }[] } };
  };
  const token = body.url?.split('/s/')[1] ?? '';
  return { res, body, token };
}

function pub(
  ctx: Ctx,
  method: 'GET' | 'POST',
  token: string,
  path: string,
  o: { json?: unknown; cookie?: string; headers?: Record<string, string> } = {},
) {
  return ctx.app.request(`${ORIGIN}/api/public/s/${token}${path}`, {
    method,
    headers: {
      ...(method === 'POST' ? csrfHeaders : {}),
      ...(o.json === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(o.cookie ? { Cookie: o.cookie } : {}),
      'CF-Connecting-IP': '203.0.113.44',
      ...o.headers,
    },
    ...(o.json === undefined ? {} : { body: JSON.stringify(o.json) }),
  });
}

const textOf = async (res: Response) => new TextDecoder().decode(await res.arrayBuffer());

async function snapshot(res: Response) {
  const body = await textOf(res);
  const headers = [...res.headers.entries()]
    .map(([key, value]) => [key.toLowerCase(), value] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { status: res.status, body, headers };
}

async function latestCode(email: string): Promise<string> {
  const { results } = await env.DB.prepare(
    'SELECT text FROM dev_outbox WHERE to_email = ? ORDER BY rowid',
  )
    .bind(email)
    .all<{ text: string }>();
  const code = /\b(\d{6})\b/.exec(results.at(-1)?.text ?? '')?.[1];
  if (!code) throw new Error(`no code mailed to ${email}`);
  return code;
}

async function verifyBuyer(ctx: Ctx, token: string): Promise<string> {
  const email = 'buyer@example.com';
  expect((await pub(ctx, 'POST', token, '/otp/request', { json: { email } })).status).toBe(202);
  const res = await pub(ctx, 'POST', token, '/otp/verify', {
    json: { email, code: await latestCode(email) },
  });
  expect(res.status).toBe(200);
  const match = new RegExp(`${COOKIE}=([^;]*)`).exec(res.headers.get('set-cookie') ?? '');
  if (!match?.[1]) throw new Error('no viewer cookie');
  return `${COOKIE}=${match[1]}`;
}

const count = async (sql: string, ...binds: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...binds)
      .first<{ n: number }>()
  )?.n;

describe('existing buyer links and an internal audience', () => {
  it('stops showing a video that became internal-only after the link was created', async () => {
    const ctx = await setup();
    const hidden = await seedVideo(ctx, HIDDEN, {
      poster: POSTER,
      segment: SEGMENT,
      chapter: CHAPTER,
      transcript: TRANSCRIPT,
    });
    const kept = await seedVideo(ctx, KEPT, { poster: 'POSTER-LX1-KEPT', segment: 'SEG-LX1-KEPT' });
    const absent = await seedVideo(ctx, 'Never shared LX1', {
      poster: 'POSTER-LX1-ABSENT',
      segment: 'SEG-LX1-ABSENT',
    });
    // The link exists while both stories are still shareable. The audience changes afterwards.
    const created = await createShare(ctx, [kept.videoId, hidden.videoId]);
    expect(created.res.status).toBe(201);
    const { token } = created;
    const cookie = await verifyBuyer(ctx, token);
    const bogus = (await newShareToken()).token;

    const before = (await (await pub(ctx, 'GET', token, '/reel', { cookie })).json()) as {
      items: { videoId: string; title: string; chapters: { title: string }[] }[];
    };
    expect(before.items.map((item) => item.title)).toEqual([KEPT, HIDDEN]);
    expect(before.items[1]?.chapters.map((chapter) => chapter.title)).toEqual([CHAPTER]);

    const posterBefore = await pub(ctx, 'GET', token, `/videos/${hidden.videoId}/poster`, {
      cookie,
    });
    expect(posterBefore.status).toBe(200);
    expect(await textOf(posterBefore)).toBe(POSTER);

    const grantBefore = await pub(ctx, 'POST', token, `/videos/${hidden.videoId}/playback-grant`, {
      cookie,
      json: {},
    });
    expect(grantBefore.status).toBe(200);
    const hiddenGrant = ((await grantBefore.json()) as { grant: string }).grant;
    const keptGrantRes = await pub(ctx, 'POST', token, `/videos/${kept.videoId}/playback-grant`, {
      cookie,
      json: {},
    });
    const keptGrant = ((await keptGrantRes.json()) as { grant: string }).grant;
    expect((await ctx.app.request(`${ORIGIN}/api/play/${hiddenGrant}/master.m3u8`)).status).toBe(
      200,
    );
    expect(
      await textOf(await ctx.app.request(`${ORIGIN}/api/play/${hiddenGrant}/480p/seg_00000.ts`)),
    ).toBe(SEGMENT);

    await pub(ctx, 'POST', token, '/consent', {
      cookie,
      json: { analytics: true, policyVersion: 'viewer-analytics-v1' },
    });
    expect(
      (
        await pub(ctx, 'POST', token, '/events', {
          cookie,
          json: { videoId: hidden.videoId, type: 'play', positionMs: 0, watchedDeltaMs: 0 },
        })
      ).status,
    ).toBe(204);
    const asked = await pub(ctx, 'POST', token, '/questions', {
      cookie,
      json: { videoId: hidden.videoId, body: 'Where does this story sit?' },
    });
    expect(asked.status).toBe(201);

    expect((await putRights(ctx, hidden.videoId, 'internal')).status).toBe(200);
    // The link's rows stay. Switching the audience back must be able to show the same link.
    expect(
      await count('SELECT COUNT(*) AS n FROM share_items WHERE video_id = ?', hidden.videoId),
    ).toBe(1);

    const landing = await pub(ctx, 'GET', token, '');
    expect(landing.headers.get('cache-control')).toBe('no-store');
    const landingBody = (await landing.json()) as {
      state: string;
      itemCount: number;
      title: string;
    };
    expect(landingBody).toMatchObject({ state: 'active', title: 'LX1 screening', itemCount: 1 });
    expect(JSON.stringify(landingBody)).not.toContain(HIDDEN);

    const reel = await pub(ctx, 'GET', token, '/reel', { cookie });
    const reelText = await reel.text();
    expect(reel.status).toBe(200);
    const reelBody = JSON.parse(reelText) as {
      items: {
        title: string;
        videoId: string;
        durationMs: number | null;
        posterUrl: string | null;
      }[];
    };
    expect(reelBody.items.map((item) => item.title)).toEqual([KEPT]);
    expect(reelText).not.toContain(HIDDEN);
    expect(reelText).not.toContain(CHAPTER);
    expect(reelText).not.toContain(TRANSCRIPT);
    expect(reelText).not.toContain(hidden.videoId);
    expect(reelText).not.toMatch(/hidden|unavailable|internal/i);

    const room = await pub(ctx, 'GET', token, '/room', { cookie });
    expect(room.headers.get('cache-control')).toBe('private, no-store');
    expect(await room.text()).not.toContain(HIDDEN);

    // Same status, body and headers as a video this link does not contain. Not a 403.
    // Cache-Control matches an unknown share token (no-store). A 410 here would name this id.
    const hiddenPoster = await pub(ctx, 'GET', token, `/videos/${hidden.videoId}/poster`, {
      cookie,
    });
    const absentPoster = await pub(ctx, 'GET', token, `/videos/${absent.videoId}/poster`, {
      cookie,
    });
    const unknownPoster = await pub(ctx, 'GET', bogus, `/videos/${hidden.videoId}/poster`, {
      cookie,
    });
    expect(await snapshot(hiddenPoster)).toEqual(await snapshot(absentPoster));
    expect(hiddenPoster.status).toBe(404);
    expect(hiddenPoster.status).not.toBe(403);
    expect(hiddenPoster.headers.get('cache-control')).toBe(
      unknownPoster.headers.get('cache-control'),
    );
    expect(hiddenPoster.headers.get('cache-control')).toBe('no-store');

    const hiddenGrantNow = await pub(
      ctx,
      'POST',
      token,
      `/videos/${hidden.videoId}/playback-grant`,
      { cookie, json: {} },
    );
    const absentGrant = await pub(ctx, 'POST', token, `/videos/${absent.videoId}/playback-grant`, {
      cookie,
      json: {},
    });
    const unknownGrant = await pub(ctx, 'POST', bogus, `/videos/${hidden.videoId}/playback-grant`, {
      cookie,
      json: {},
    });
    expect(await snapshot(hiddenGrantNow)).toEqual(await snapshot(absentGrant));
    expect(hiddenGrantNow.status).not.toBe(403);
    expect(hiddenGrantNow.headers.get('cache-control')).toBe(
      unknownGrant.headers.get('cache-control'),
    );

    const event = { type: 'play', positionMs: 0, watchedDeltaMs: 0 };
    const hiddenEvent = await pub(ctx, 'POST', token, '/events', {
      cookie,
      json: { videoId: hidden.videoId, ...event },
    });
    const absentEvent = await pub(ctx, 'POST', token, '/events', {
      cookie,
      json: { videoId: absent.videoId, ...event },
    });
    expect(await snapshot(hiddenEvent)).toEqual(await snapshot(absentEvent));
    expect(await count('SELECT COUNT(*) AS n FROM view_events')).toBe(1);

    const missingManifest = await snapshot(
      await ctx.app.request(`${ORIGIN}/api/play/${keptGrant}/360p/index.m3u8`),
    );
    const hiddenMaster = await ctx.app.request(`${ORIGIN}/api/play/${hiddenGrant}/master.m3u8`);
    const hiddenRendition = await snapshot(
      await ctx.app.request(`${ORIGIN}/api/play/${hiddenGrant}/480p/index.m3u8`),
    );
    expect(await snapshot(hiddenMaster)).toEqual(missingManifest);
    expect(hiddenMaster.status).toBe(404);
    expect(hiddenMaster.status).not.toBe(403);
    expect(hiddenRendition).toEqual(missingManifest);
    expect(hiddenMaster.headers.get('cache-control')).toBe('no-store');
    expect((await ctx.app.request(`${ORIGIN}/api/play/${keptGrant}/master.m3u8`)).status).toBe(200);

    const missingSegment = await ctx.app.request(
      `${ORIGIN}/api/play/${keptGrant}/480p/seg_00099.ts`,
    );
    const hiddenSegment = await ctx.app.request(
      `${ORIGIN}/api/play/${hiddenGrant}/480p/seg_00000.ts`,
    );
    const hiddenRange = await ctx.app.request(
      `${ORIGIN}/api/play/${hiddenGrant}/480p/seg_00000.ts`,
      { headers: { Range: 'bytes=0-3' } },
    );
    expect(await snapshot(hiddenSegment)).toEqual(await snapshot(missingSegment));
    expect(hiddenSegment.status).toBe(404);
    expect(hiddenSegment.status).not.toBe(403);
    expect(hiddenSegment.headers.get('cache-control')).toBe('no-store');
    const ranged = await snapshot(hiddenRange);
    expect(ranged.status).toBe(404);
    expect(ranged.body).not.toContain(SEGMENT);
    expect(ranged.headers.find(([key]) => key === 'cache-control')?.[1]).toBe('no-store');

    for (const suffix of ['captions', 'transcript', 'download', 'thumbnail']) {
      const onLink = await pub(ctx, 'GET', token, `/videos/${hidden.videoId}/${suffix}`, {
        cookie,
      });
      const unknown = await pub(ctx, 'GET', bogus, `/videos/${hidden.videoId}/${suffix}`, {
        cookie,
      });
      const onLinkSnap = await snapshot(onLink);
      expect(onLinkSnap).toEqual(await snapshot(unknown));
      expect(onLinkSnap.body).not.toContain(HIDDEN);
      expect(onLinkSnap.body).not.toContain(TRANSCRIPT);
      expect(onLinkSnap.body).not.toContain(POSTER);
    }

    const questions = await pub(ctx, 'GET', token, '/questions', { cookie });
    const questionBody = (await questions.json()) as {
      items: { body: string; videoId: string | null; videoTitle: string | null }[];
    };
    expect(questionBody.items).toEqual([
      expect.objectContaining({
        body: 'Where does this story sit?',
        videoId: null,
        videoTitle: null,
      }),
    ]);
    expect(JSON.stringify(questionBody)).not.toContain(HIDDEN);
    const staffQuestions = await call(ctx.app, 'GET', `/api/shares/${created.body.id}/questions`, {
      cookie: ctx.member.cookie,
    });
    expect(await staffQuestions.text()).toContain(HIDDEN);

    const hiddenAsk = await pub(ctx, 'POST', token, '/questions', {
      cookie,
      json: { videoId: hidden.videoId, body: 'Still there?' },
    });
    const absentAsk = await pub(ctx, 'POST', token, '/questions', {
      cookie,
      json: { videoId: absent.videoId, body: 'Still there?' },
    });
    expect(await snapshot(hiddenAsk)).toEqual(await snapshot(absentAsk));

    const again = await createShare(ctx, [hidden.videoId]);
    expect(again.res.status).toBe(409);
    expect(again.body.error?.details?.rightsBlocked).toEqual([
      { videoId: hidden.videoId, reason: 'internal_only' },
    ]);

    // In the app, a signed-in member still sees and plays the story.
    const detail = await call(ctx.app, 'GET', `/api/videos/${hidden.videoId}`, {
      cookie: ctx.member.cookie,
    });
    expect(detail.status).toBe(200);
    const detailText = await detail.text();
    expect(detailText).toContain(HIDDEN);
    expect(detailText).toContain(TRANSCRIPT);
    const library = await call(ctx.app, 'GET', '/api/library', { cookie: ctx.member.cookie });
    expect(await library.text()).toContain(hidden.videoId);
    const memberGrant = await call(
      ctx.app,
      'POST',
      `/api/videos/${hidden.videoId}/playback-grant`,
      {
        cookie: ctx.member.cookie,
        json: {},
      },
    );
    expect(memberGrant.status).toBe(200);
    const memberPlay = ((await memberGrant.json()) as { grant: string }).grant;
    expect((await ctx.app.request(`${ORIGIN}/api/play/${memberPlay}/master.m3u8`)).status).toBe(
      200,
    );
    expect(
      await textOf(await ctx.app.request(`${ORIGIN}/api/play/${memberPlay}/480p/seg_00000.ts`)),
    ).toBe(SEGMENT);

    expect((await putRights(ctx, hidden.videoId, 'external')).status).toBe(200);
    const restored = (await (await pub(ctx, 'GET', token, '/reel', { cookie })).json()) as {
      items: { title: string; durationMs: number }[];
    };
    expect(restored.items.map((item) => item.title)).toEqual([KEPT, HIDDEN]);
    expect(restored.items[1]?.durationMs).toBe(90_000);
    const posterBack = await pub(ctx, 'GET', token, `/videos/${hidden.videoId}/poster`, { cookie });
    expect(posterBack.status).toBe(200);
    expect(await textOf(posterBack)).toBe(POSTER);
    const landingBack = (await (await pub(ctx, 'GET', token, '')).json()) as { itemCount: number };
    expect(landingBack.itemCount).toBe(2);
    expect(await count('SELECT COUNT(*) AS n FROM share_items')).toBe(2);

    // named_client stays on the link. Only internal is withheld.
    expect((await putRights(ctx, hidden.videoId, 'named_client')).status).toBe(200);
    const named = (await (await pub(ctx, 'GET', token, '/reel', { cookie })).json()) as {
      items: { title: string }[];
    };
    expect(named.items.map((item) => item.title)).toEqual([KEPT, HIDDEN]);
  }, 20_000);

  it('rebuilds a generated title so the landing and the reel do not name an internal video', async () => {
    const ctx = await setup();
    const hidden = await seedVideo(ctx, HIDDEN, { poster: POSTER, segment: SEGMENT });
    const kept = await seedVideo(ctx, KEPT, { poster: 'POSTER-LX1-KEPT', segment: 'SEG-LX1-KEPT' });
    const create = (title?: string) =>
      call(ctx.app, 'POST', '/api/shares', {
        cookie: ctx.member.cookie,
        json: {
          videoIds: [hidden.videoId, kept.videoId],
          recipients: [],
          expiry: { kind: 'days', days: 30 },
          watermark: false,
          ...(title ? { title } : {}),
        },
      });
    const generatedRes = await create();
    const customRes = await create('Q3 stories');
    expect(generatedRes.status).toBe(201);
    expect(customRes.status).toBe(201);
    const generated = (await generatedRes.json()) as { id: string; url: string };
    const custom = (await customRes.json()) as { url: string };
    const generatedToken = generated.url.split('/s/')[1] ?? '';
    const customToken = custom.url.split('/s/')[1] ?? '';
    expect((await putRights(ctx, hidden.videoId, 'internal')).status).toBe(200);

    const landing = (await (await pub(ctx, 'GET', generatedToken, '')).json()) as {
      title: string;
      itemCount: number;
    };
    expect(landing).toEqual(
      expect.objectContaining({ title: KEPT, itemCount: 1, state: 'active' }),
    );
    expect(JSON.stringify(landing)).not.toContain(HIDDEN);
    const customLanding = (await (await pub(ctx, 'GET', customToken, '')).json()) as {
      title: string;
      itemCount: number;
    };
    expect(customLanding).toMatchObject({ title: 'Q3 stories', itemCount: 1 });

    const cookie = await verifyBuyer(ctx, generatedToken);
    const reel = (await (await pub(ctx, 'GET', generatedToken, '/reel', { cookie })).json()) as {
      title: string;
      items: { title: string }[];
    };
    expect(reel.title).toBe(KEPT);
    expect(reel.items.map((item) => item.title)).toEqual([KEPT]);
    expect(JSON.stringify(reel)).not.toContain(HIDDEN);

    const detail = await call(ctx.app, 'GET', `/api/shares/${generated.id}`, {
      cookie: ctx.member.cookie,
    });
    expect(detail.status).toBe(200);
    expect(((await detail.json()) as { share: { title: string } }).share.title).toBe(
      `${HIDDEN} + 1 more`,
    );

    expect((await putRights(ctx, hidden.videoId, 'external')).status).toBe(200);
    const restored = (await (await pub(ctx, 'GET', generatedToken, '')).json()) as {
      title: string;
      itemCount: number;
    };
    expect(restored).toMatchObject({ title: `${HIDDEN} + 1 more`, itemCount: 2 });
  });

  it('matches an all-internal landing to a link with no videos', async () => {
    const ctx = await setup();
    const hidden = await seedVideo(ctx, HIDDEN, { poster: POSTER, segment: SEGMENT });
    const gone = await seedVideo(ctx, 'Removed from the link LX1', {
      poster: 'POSTER-LX1-GONE',
      segment: 'SEG-LX1-GONE',
    });
    expect((await putRights(ctx, hidden.videoId, 'external')).status).toBe(200);
    expect((await putRights(ctx, gone.videoId, 'external')).status).toBe(200);
    const internalShare = await createShare(ctx, [hidden.videoId]);
    const emptyShare = await createShare(ctx, [gone.videoId]);
    expect(internalShare.res.status).toBe(201);
    expect(emptyShare.res.status).toBe(201);
    expect((await putRights(ctx, hidden.videoId, 'internal')).status).toBe(200);
    await env.DB.prepare('DELETE FROM share_items WHERE share_id = ?')
      .bind(emptyShare.body.id)
      .run();

    const internalRes = await pub(ctx, 'GET', internalShare.token, '');
    const emptyRes = await pub(ctx, 'GET', emptyShare.token, '');
    expect(internalRes.status).toBe(emptyRes.status);
    expect(internalRes.status).toBe(200);
    expect(internalRes.headers.get('cache-control')).toBe(emptyRes.headers.get('cache-control'));
    const internalBody = await internalRes.json();
    const emptyBody = await emptyRes.json();
    expect(internalBody).toEqual(emptyBody);
    expect(internalBody).toMatchObject({ state: 'active', itemCount: 0 });
    const text = JSON.stringify(internalBody);
    expect(text).not.toContain(HIDDEN);
    expect(text).not.toContain('Removed from the link LX1');
    expect(text).not.toContain(hidden.videoId);
    expect(text).not.toContain('0 videos');
  });

  it('still refuses a new share of an internal-only video', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, HIDDEN, { poster: POSTER, segment: SEGMENT });
    expect((await putRights(ctx, video.videoId, 'internal')).status).toBe(200);
    const created = await createShare(ctx, [video.videoId]);
    expect(created.res.status).toBe(409);
    expect(created.body.error?.details?.rightsBlocked).toEqual([
      { videoId: video.videoId, reason: 'internal_only' },
    ]);
    expect(await count('SELECT COUNT(*) AS n FROM shares')).toBe(0);
  });

  /**
   * A conditional request must not be answered with 304 before the audience check. 304 would reuse a
   * poster fetched while the video was still visible. The real answer is the same denial as with no
   * conditional headers, and the response carries no validator a cache could use.
   */
  it('does not answer a conditional poster request with 304', async () => {
    const ctx = await setup();
    const hidden = await seedVideo(ctx, HIDDEN, { poster: POSTER, segment: SEGMENT });
    const created = await createShare(ctx, [hidden.videoId]);
    expect(created.res.status).toBe(201);
    const cookie = await verifyBuyer(ctx, created.token);
    expect((await putRights(ctx, hidden.videoId, 'internal')).status).toBe(200);

    const conditionals = [
      { 'If-None-Match': '"poster-v1"' },
      { 'If-None-Match': '*' },
      { 'If-Modified-Since': 'Tue, 15 Nov 1994 12:45:26 GMT' },
    ];
    for (const headers of conditionals) {
      const hiddenPoster = await pub(
        ctx,
        'GET',
        created.token,
        `/videos/${hidden.videoId}/poster`,
        {
          cookie,
          headers,
        },
      );
      expect(hiddenPoster.status, JSON.stringify(headers)).toBe(404);
      expect(hiddenPoster.status).not.toBe(304);
      expect(hiddenPoster.headers.get('cache-control')).toBe('no-store');
      expect(hiddenPoster.headers.get('etag')).toBeNull();
      expect(hiddenPoster.headers.get('last-modified')).toBeNull();
      expect(await textOf(hiddenPoster)).not.toContain(POSTER);
    }

    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START, created.body.id)
      .run();
    const dead = (await newShareToken()).token;
    for (const token of [created.token, dead]) {
      for (const headers of conditionals) {
        const res = await pub(ctx, 'GET', token, `/videos/${hidden.videoId}/poster`, {
          cookie,
          headers,
        });
        expect(res.status, `${token.slice(0, 6)} ${JSON.stringify(headers)}`).toBe(410);
        expect(res.status).not.toBe(304);
        expect(res.headers.get('etag')).toBeNull();
        expect(res.headers.get('last-modified')).toBeNull();
      }
    }
  });

  it('answers a revoked poster with 410 before any session or video read', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, HIDDEN, { poster: POSTER, segment: SEGMENT });
    const created = await createShare(ctx, [video.videoId]);
    expect(created.res.status).toBe(201);
    const cookie = await verifyBuyer(ctx, created.token);
    await env.DB.prepare('UPDATE shares SET revoked_at = ? WHERE id = ?')
      .bind(START, created.body.id)
      .run();

    const findSession = vi.spyOn(viewers, 'findSession');
    const findWithdrawal = vi.spyOn(viewers, 'findSessionForWithdrawal');
    const itemOf = vi.spyOn(viewers, 'itemOf');
    const reelOf = vi.spyOn(viewers, 'reelOf');
    const audienceOf = vi.spyOn(viewers, 'audienceOf');
    try {
      const res = await pub(ctx, 'GET', created.token, `/videos/${video.videoId}/poster`, {
        cookie,
      });
      expect(res.status).toBe(410);
      expect(findSession).not.toHaveBeenCalled();
      expect(findWithdrawal).not.toHaveBeenCalled();
      expect(itemOf).not.toHaveBeenCalled();
      expect(reelOf).not.toHaveBeenCalled();
      expect(audienceOf).not.toHaveBeenCalled();
    } finally {
      findSession.mockRestore();
      findWithdrawal.mockRestore();
      itemOf.mockRestore();
      reelOf.mockRestore();
      audienceOf.mockRestore();
    }
  });

  it('revalidates a visible buyer poster on every request', async () => {
    // `private, no-cache` stores the picture only as a copy that must be checked again before it is
    // shown. `private, max-age=300` would keep showing it for five minutes after the audience becomes
    // internal, without asking the server. `no-store` would also revalidate, and would forbid keeping
    // the copy at all. Revalidation is the requirement.
    const ctx = await setup();
    const video = await seedVideo(ctx, KEPT, {
      poster: 'POSTER-LX1-KEPT',
      segment: 'SEG-LX1-KEPT',
    });
    const created = await createShare(ctx, [video.videoId]);
    expect(created.res.status).toBe(201);
    const cookie = await verifyBuyer(ctx, created.token);
    const poster = await pub(ctx, 'GET', created.token, `/videos/${video.videoId}/poster`, {
      cookie,
    });
    expect(poster.status).toBe(200);
    expect(poster.headers.get('cache-control')).toBe('private, no-store');
  });
});
