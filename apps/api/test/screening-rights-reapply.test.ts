import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '@vision/core';
import { createDb, settingsRepo, videos } from '@vision/db';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

/**
 * S1-1 / S6-1. A screening created while a story may be shared must stop showing it once rights
 * no longer allow a link: internal audience, revoke, expiry, staleness, or a channel list that
 * leaves out the link. The denial matches a video the link does not contain.
 */

const START = 1_700_000_000_000;
/** Calendar date string strictly before START, matching PutVideoRightsBody's YYYY-MM-DD rule. */
const PAST_DAY = '2023-11-13';
const db = createDb(env.DB);
const clock = { t: START, now: () => clock.t };
const COOKIE = '__Host-vision_viewer';
const BLOCKED = 'Synthetic blocked story';
const KEPT = 'Synthetic kept story';
const CHAPTER = 'Synthetic blocked chapter';
const POSTER = 'POSTER-SYNTHETIC-BLOCKED';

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

async function seedVideo(ctx: Ctx, title: string, poster: string) {
  const videoId = newId(START);
  const versionId = newId(START);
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
    .bind(
      `videos/${videoId}/versions/${versionId}/hls/`,
      `posters/${videoId}.jpg`,
      90_000,
      versionId,
    )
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
      JSON.stringify([{ startMs: 0, endMs: 1000, text: 'Synthetic transcript line' }]),
      JSON.stringify([
        { startMs: 0, title: title === BLOCKED ? CHAPTER : 'Synthetic kept chapter' },
      ]),
      'Synthetic summary',
      START,
    )
    .run();
  await env.BUCKET.put(`posters/${videoId}.jpg`, poster);
  return { videoId, versionId };
}

type RightsOver = {
  status?: 'unreviewed' | 'cleared' | 'illustrative' | 'revoked';
  audience?: 'internal' | 'named_client' | 'external' | null;
  channels?: readonly ('link' | 'email' | 'meeting')[];
  expiresAt?: string | null;
  reviewDueAt?: string | null;
};

function putFacts(ctx: Ctx, videoId: string, over: RightsOver = {}) {
  return call(ctx.app, 'PUT', `/api/admin/videos/${videoId}/rights`, {
    cookie: ctx.admin.cookie,
    json: {
      status: 'cleared',
      audience: 'external',
      channels: ['link'],
      evidenceSource: 'Synthetic permission record',
      evidenceDate: PAST_DAY,
      caveats: null,
      approvedVersionId: null,
      reviewDueAt: null,
      expiresAt: null,
      ownerRole: null,
      ...over,
    },
  });
}

async function createShare(ctx: Ctx, videoIds: string[]) {
  const res = await call(ctx.app, 'POST', '/api/shares', {
    cookie: ctx.member.cookie,
    json: {
      videoIds,
      recipients: [],
      expiry: { kind: 'days', days: 30 },
      title: 'Synthetic screening',
      message: 'A synthetic note',
      watermark: false,
    },
  });
  const body = (await res.json()) as { id?: string; url?: string };
  return { res, id: body.id ?? '', token: body.url?.split('/s/')[1] ?? '' };
}

function pub(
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
      'CF-Connecting-IP': '203.0.113.44',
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

const blocks = [
  ['internal', { audience: 'internal' as const }],
  ['revoked', { status: 'revoked' as const }],
  ['expired', { expiresAt: PAST_DAY }],
  ['stale', { reviewDueAt: PAST_DAY }],
  ['not allowed on links', { channels: ['meeting' as const] }],
] as const;

describe('existing screenings re-check rights', () => {
  it.each(blocks)(
    'stops showing a story that became %s (reel is not available, grant is not 200)',
    async (_label, over) => {
      const ctx = await setup();
      const hidden = await seedVideo(ctx, BLOCKED, POSTER);
      const kept = await seedVideo(ctx, KEPT, 'POSTER-SYNTHETIC-KEPT');
      const absent = await seedVideo(ctx, 'Synthetic absent story', 'POSTER-SYNTHETIC-ABSENT');
      const created = await createShare(ctx, [kept.videoId, hidden.videoId]);
      expect(created.res.status).toBe(201);
      const { token } = created;
      const cookie = await verifyBuyer(ctx, token);

      const before = (await (await pub(ctx, 'GET', token, '/reel', { cookie })).json()) as {
        items: { videoId: string; title: string; available: boolean }[];
      };
      expect(before.items.map((item) => item.title)).toEqual([KEPT, BLOCKED]);
      expect(before.items[1]?.available).toBe(true);
      expect(
        (
          await pub(ctx, 'POST', token, `/videos/${hidden.videoId}/playback-grant`, {
            cookie,
            json: {},
          })
        ).status,
      ).toBe(200);
      const asked = await pub(ctx, 'POST', token, '/questions', {
        cookie,
        json: { videoId: hidden.videoId, body: 'Where does this synthetic story sit?' },
      });
      expect(asked.status).toBe(201);
      const beforeLanding = await (await pub(ctx, 'GET', token, '')).json();
      expect(beforeLanding).toEqual({ state: 'verify' });

      expect((await putFacts(ctx, hidden.videoId, over)).status).toBe(200);
      expect(
        await count('SELECT COUNT(*) AS n FROM share_items WHERE video_id = ?', hidden.videoId),
      ).toBe(1);

      const landing = await (await pub(ctx, 'GET', token, '')).json();
      expect(landing).toEqual({ state: 'verify' });

      const reelRes = await pub(ctx, 'GET', token, '/reel', { cookie });
      const reelText = await reelRes.text();
      const reel = JSON.parse(reelText) as {
        items: { videoId: string; title: string; available: boolean }[];
      };
      expect(reel.items.some((item) => item.videoId === hidden.videoId && item.available)).toBe(
        false,
      );
      expect(reel.items.map((item) => item.videoId)).toEqual([kept.videoId]);
      expect(reel.items[0]?.available).toBe(true);
      expect(reelText).not.toContain(BLOCKED);
      expect(reelText).not.toContain(CHAPTER);
      expect(reelText).not.toContain(hidden.videoId);

      const hiddenPoster = await pub(ctx, 'GET', token, `/videos/${hidden.videoId}/poster`, {
        cookie,
      });
      const absentPoster = await pub(ctx, 'GET', token, `/videos/${absent.videoId}/poster`, {
        cookie,
      });
      expect(hiddenPoster.status).toBe(404);
      expect(hiddenPoster.status).not.toBe(403);
      expect(await snapshot(hiddenPoster)).toEqual(await snapshot(absentPoster));
      expect(hiddenPoster.headers.get('cache-control')).toBe('no-store');

      const hiddenGrant = await pub(
        ctx,
        'POST',
        token,
        `/videos/${hidden.videoId}/playback-grant`,
        {
          cookie,
          json: {},
        },
      );
      const absentGrant = await pub(
        ctx,
        'POST',
        token,
        `/videos/${absent.videoId}/playback-grant`,
        {
          cookie,
          json: {},
        },
      );
      expect(hiddenGrant.status).toBe(404);
      expect(hiddenGrant.status).not.toBe(200);
      expect(hiddenGrant.status).not.toBe(403);
      expect(await snapshot(hiddenGrant)).toEqual(await snapshot(absentGrant));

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
      expect(await count('SELECT COUNT(*) AS n FROM view_events')).toBe(0);

      const questions = await pub(ctx, 'GET', token, '/questions', { cookie });
      const questionText = await questions.text();
      const questionBody = JSON.parse(questionText) as {
        items: { body: string; videoId: string | null; videoTitle: string | null }[];
      };
      expect(questionBody.items).toEqual([
        expect.objectContaining({
          body: 'Where does this synthetic story sit?',
          videoId: null,
          videoTitle: null,
        }),
      ]);
      expect(questionText).not.toContain(BLOCKED);

      const hiddenAsk = await pub(ctx, 'POST', token, '/questions', {
        cookie,
        json: { videoId: hidden.videoId, body: 'Still there?' },
      });
      const absentAsk = await pub(ctx, 'POST', token, '/questions', {
        cookie,
        json: { videoId: absent.videoId, body: 'Still there?' },
      });
      expect(await snapshot(hiddenAsk)).toEqual(await snapshot(absentAsk));

      const keptGrant = await pub(ctx, 'POST', token, `/videos/${kept.videoId}/playback-grant`, {
        cookie,
        json: {},
      });
      expect(keptGrant.status).toBe(200);

      expect((await putFacts(ctx, hidden.videoId)).status).toBe(200);
      const restored = (await (await pub(ctx, 'GET', token, '/reel', { cookie })).json()) as {
        items: { title: string; available: boolean }[];
      };
      expect(restored.items.map((item) => item.title)).toEqual([KEPT, BLOCKED]);
      expect(restored.items[1]?.available).toBe(true);
      expect(
        (
          await pub(ctx, 'POST', token, `/videos/${hidden.videoId}/playback-grant`, {
            cookie,
            json: {},
          })
        ).status,
      ).toBe(200);
    },
    30_000,
  );

  it('still plays a revoked story for a signed-in member', async () => {
    const ctx = await setup();
    const hidden = await seedVideo(ctx, BLOCKED, POSTER);
    const created = await createShare(ctx, [hidden.videoId]);
    expect(created.res.status).toBe(201);
    expect((await putFacts(ctx, hidden.videoId, { status: 'revoked' })).status).toBe(200);
    const detail = await call(ctx.app, 'GET', `/api/videos/${hidden.videoId}`, {
      cookie: ctx.member.cookie,
    });
    expect(detail.status).toBe(200);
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
  });

  const MASTER =
    '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480\n480p/index.m3u8\n';
  const RENDITION =
    '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.000,\nseg_00000.ts\n#EXT-X-ENDLIST\n';

  async function publishHls(videoId: string, versionId: string) {
    const prefix = `videos/${videoId}/versions/${versionId}/hls/`;
    await env.BUCKET.put(`${prefix}master.m3u8`, MASTER);
    await env.BUCKET.put(`${prefix}480p/index.m3u8`, RENDITION);
    await env.BUCKET.put(`${prefix}480p/seg_00000.ts`, 'SEG-SYNTHETIC');
  }

  it('stops a grant minted before a revoke from serving the manifest or a segment', async () => {
    const ctx = await setup();
    const hidden = await seedVideo(ctx, BLOCKED, POSTER);
    await publishHls(hidden.videoId, hidden.versionId);
    expect((await putFacts(ctx, hidden.videoId)).status).toBe(200);
    const created = await createShare(ctx, [hidden.videoId]);
    expect(created.res.status).toBe(201);
    const cookie = await verifyBuyer(ctx, created.token);
    const granted = await pub(
      ctx,
      'POST',
      created.token,
      `/videos/${hidden.videoId}/playback-grant`,
      {
        cookie,
        json: {},
      },
    );
    expect(granted.status).toBe(200);
    const grant = ((await granted.json()) as { grant: string }).grant;
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/master.m3u8`)).status).toBe(200);
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/480p/seg_00000.ts`)).status).toBe(
      200,
    );

    expect((await putFacts(ctx, hidden.videoId, { status: 'revoked' })).status).toBe(200);
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/master.m3u8`)).status).toBe(404);
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/480p/seg_00000.ts`)).status).toBe(
      404,
    );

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
  }, 30_000);

  it('reads the rights gate once across two segments', async () => {
    const ctx = await setup();
    const kept = await seedVideo(ctx, KEPT, 'POSTER-SYNTHETIC-KEPT');
    await publishHls(kept.videoId, kept.versionId);
    expect((await putFacts(ctx, kept.videoId)).status).toBe(200);
    const created = await createShare(ctx, [kept.videoId]);
    expect(created.res.status).toBe(201);
    const cookie = await verifyBuyer(ctx, created.token);
    const granted = await pub(
      ctx,
      'POST',
      created.token,
      `/videos/${kept.videoId}/playback-grant`,
      {
        cookie,
        json: {},
      },
    );
    const grant = ((await granted.json()) as { grant: string }).grant;
    const gateReads = vi.spyOn(settingsRepo, 'get');
    const first = await ctx.app.request(`${ORIGIN}/api/play/${grant}/480p/seg_00000.ts`);
    const second = await ctx.app.request(`${ORIGIN}/api/play/${grant}/480p/seg_00000.ts`);
    const reads = gateReads.mock.calls.filter((call) => call[1] === 'rightsGate').length;
    gateReads.mockRestore();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(reads).toBe(1);
  }, 30_000);

  const closedWhenEnforced = [
    ['missing rights row', null],
    ['unreviewed', { status: 'unreviewed' as const }],
    ['null audience', { status: 'unreviewed' as const, audience: null, channels: [] as const }],
  ] as const;

  it.each(closedWhenEnforced)(
    'hides a %s on an existing link when the gate is enforce, and shows it when the gate is off',
    async (_label, over) => {
      const ctx = await setup();
      try {
        expect(
          (
            await call(ctx.app, 'PUT', '/api/admin/settings/rooms', {
              cookie: ctx.admin.cookie,
              json: { rightsGate: 'off' },
            })
          ).status,
        ).toBe(200);
        const subject = await seedVideo(ctx, BLOCKED, POSTER);
        const kept = await seedVideo(ctx, KEPT, 'POSTER-SYNTHETIC-KEPT');
        const absent = await seedVideo(ctx, 'Synthetic absent story', 'POSTER-SYNTHETIC-ABSENT');
        expect((await putFacts(ctx, kept.videoId)).status).toBe(200);
        const created = await createShare(ctx, [kept.videoId, subject.videoId]);
        expect(created.res.status).toBe(201);
        const { token } = created;
        const cookie = await verifyBuyer(ctx, token);
        if (over) expect((await putFacts(ctx, subject.videoId, over)).status).toBe(200);

        const openLanding = await (await pub(ctx, 'GET', token, '')).json();
        expect(openLanding).toEqual({ state: 'verify' });
        const openReel = (await (await pub(ctx, 'GET', token, '/reel', { cookie })).json()) as {
          items: { videoId: string }[];
        };
        expect(openReel.items.map((item) => item.videoId)).toEqual([kept.videoId, subject.videoId]);
        expect(
          (
            await pub(ctx, 'POST', token, `/videos/${subject.videoId}/playback-grant`, {
              cookie,
              json: {},
            })
          ).status,
        ).toBe(200);

        expect(
          (
            await call(ctx.app, 'PUT', '/api/admin/settings/rooms', {
              cookie: ctx.admin.cookie,
              json: { rightsGate: 'enforce' },
            })
          ).status,
        ).toBe(200);
        const closedLanding = await (await pub(ctx, 'GET', token, '')).json();
        expect(closedLanding).toEqual({ state: 'verify' });
        const closedReel = await pub(ctx, 'GET', token, '/reel', { cookie });
        const closedText = await closedReel.text();
        const closedBody = JSON.parse(closedText) as { items: { videoId: string }[] };
        expect(closedBody.items.map((item) => item.videoId)).toEqual([kept.videoId]);
        expect(closedText).not.toContain(BLOCKED);
        expect(closedText).not.toContain(subject.videoId);
        const hiddenGrant = await pub(
          ctx,
          'POST',
          token,
          `/videos/${subject.videoId}/playback-grant`,
          { cookie, json: {} },
        );
        const absentGrant = await pub(
          ctx,
          'POST',
          token,
          `/videos/${absent.videoId}/playback-grant`,
          { cookie, json: {} },
        );
        expect(hiddenGrant.status).toBe(404);
        expect(await snapshot(hiddenGrant)).toEqual(await snapshot(absentGrant));
        expect(
          (
            await pub(ctx, 'POST', token, `/videos/${kept.videoId}/playback-grant`, {
              cookie,
              json: {},
            })
          ).status,
        ).toBe(200);

        expect(
          (
            await call(ctx.app, 'PUT', '/api/admin/settings/rooms', {
              cookie: ctx.admin.cookie,
              json: { rightsGate: 'off' },
            })
          ).status,
        ).toBe(200);
        const restoredReel = (await (await pub(ctx, 'GET', token, '/reel', { cookie })).json()) as {
          items: { videoId: string }[];
        };
        expect(restoredReel.items.map((item) => item.videoId)).toEqual([
          kept.videoId,
          subject.videoId,
        ]);
      } finally {
        await env.DB.prepare(`DELETE FROM settings WHERE key = 'rightsGate'`).run();
      }
    },
    30_000,
  );
});
