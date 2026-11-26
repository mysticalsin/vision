import { beforeEach, describe, expect, it } from 'vitest';
import { signGrant, verifyGrant } from '@vision/core';
import { call } from './helpers.js';
import {
  createDraft,
  landingContext,
  MASTER,
  readJson,
  resetLandingDb,
  seedVideo,
  START,
  type CreatedPack,
  type PublishedPage,
} from './landing-helpers.js';

const SECRET = 'test-playback-secret-0123456789abcdef0123456789';

beforeEach(resetLandingDb);

async function readyPack() {
  const ctx = await landingContext();
  const video = await seedVideo(ctx.deps, ctx.member.user.id);
  const other = await seedVideo(ctx.deps, ctx.member.user.id);
  const created = await createDraft(ctx.app, ctx.member.cookie, video.videoId, 'northwind-intro');
  expect(created.status).toBe(201);
  const pack = await readJson<CreatedPack>(created);
  const draftGrant = await signGrant(
    {
      sub: `landing:${pack.id}`,
      videoId: video.videoId,
      versionId: video.versionId,
      exp: START + 300_000,
    },
    SECRET,
  );
  const published = await call(ctx.app, 'POST', `/api/landings/${pack.id}/publish`, {
    cookie: ctx.member.cookie,
  });
  expect(published.status).toBe(200);
  return { ...ctx, video, other, packId: pack.id, draftGrant };
}

describe('landing media authorization', () => {
  it('serves a signed url for the bound video and refuses a draft address', async () => {
    const ctx = await readyPack();
    const draft = await call(ctx.app, 'GET', '/api/public/l/not-a-page');
    expect(draft.status).toBe(404);
    expect(JSON.stringify(await draft.json())).not.toContain('grant');

    const page = await call(ctx.app, 'GET', '/api/public/l/northwind-intro');
    expect(page.status).toBe(200);
    const body = await readJson<PublishedPage>(page);
    expect(body.state).toBe('published');
    expect(body.blocks[0]?.headline).toBe('Northwind intro');
    expect(body.blocks[2]?.href).toBe('https://example.com/northwind');
    expect(body.media.base).toBe(`/api/play/${body.media.grant}/`);
    const claims = await verifyGrant(body.media.grant, SECRET, START);
    expect(claims).toMatchObject({
      sub: `landing:${ctx.packId}`,
      videoId: ctx.video.videoId,
      versionId: ctx.video.versionId,
    });
    const master = await call(ctx.app, 'GET', `${body.media.base}master.m3u8`);
    expect(master.status).toBe(200);
    const text = new TextDecoder().decode(await master.arrayBuffer());
    expect(text).toContain(`/api/play/${body.media.grant}/720p/index.m3u8`);
    expect(text).not.toContain('videos/');
    expect(text).not.toContain(MASTER.trim());
  });

  it('refuses a bad, expired, mismatched, or stale landing grant', async () => {
    const ctx = await readyPack();
    const cases: Array<{ path: string; status: number }> = [
      { path: '/api/play/not-a-grant/master.m3u8', status: 403 },
      { path: `/api/play/${ctx.draftGrant.slice(0, -2)}aa/master.m3u8`, status: 403 },
    ];
    const expired = await signGrant(
      {
        sub: `landing:${ctx.packId}`,
        videoId: ctx.video.videoId,
        versionId: ctx.video.versionId,
        exp: START,
      },
      SECRET,
    );
    const otherVideo = await signGrant(
      {
        sub: `landing:${ctx.packId}`,
        videoId: ctx.other.videoId,
        versionId: ctx.other.versionId,
        exp: START + 300_000,
      },
      SECRET,
    );
    const otherVersion = await signGrant(
      {
        sub: `landing:${ctx.packId}`,
        videoId: ctx.video.videoId,
        versionId: ctx.other.versionId,
        exp: START + 300_000,
      },
      SECRET,
    );
    cases.push(
      { path: `/api/play/${expired}/master.m3u8`, status: 403 },
      { path: `/api/play/${otherVideo}/master.m3u8`, status: 403 },
      { path: `/api/play/${otherVersion}/master.m3u8`, status: 403 },
      { path: `/api/play/${ctx.draftGrant}/720p/not_a_segment.ts`, status: 400 },
    );
    for (const item of cases) {
      const res = await call(ctx.app, 'GET', item.path);
      expect(res.status, item.path).toBe(item.status);
    }

    const { env } = await import('cloudflare:test');
    await env.DB.prepare(`UPDATE videos SET status = 'archived' WHERE id = ?`)
      .bind(ctx.video.videoId)
      .run();
    const page = await call(ctx.app, 'GET', '/api/public/l/northwind-intro');
    expect(page.status).toBe(200);
    const unavailable = await page.json();
    expect(unavailable).toEqual({
      state: 'unavailable',
      slug: 'northwind-intro',
      message: 'This page is not available right now.',
    });
    const live = await signGrant(
      {
        sub: `landing:${ctx.packId}`,
        videoId: ctx.video.videoId,
        versionId: ctx.video.versionId,
        exp: START + 300_000,
      },
      SECRET,
    );
    const refused = await call(ctx.app, 'GET', `/api/play/${live}/master.m3u8`);
    expect(refused.status).toBe(403);
  });

  it('refuses a landing grant while the pack is still a draft', async () => {
    const ctx = await landingContext();
    const video = await seedVideo(ctx.deps, ctx.member.user.id);
    const created = await createDraft(ctx.app, ctx.member.cookie, video.videoId, 'northwind-draft');
    const pack = await readJson<CreatedPack>(created);
    const grant = await signGrant(
      {
        sub: `landing:${pack.id}`,
        videoId: video.videoId,
        versionId: video.versionId,
        exp: START + 300_000,
      },
      SECRET,
    );
    const refused = await call(ctx.app, 'GET', `/api/play/${grant}/master.m3u8`);
    expect(refused.status).toBe(403);
    const published = await call(ctx.app, 'POST', `/api/landings/${pack.id}/publish`, {
      cookie: ctx.member.cookie,
    });
    expect(published.status).toBe(200);
    const allowed = await call(ctx.app, 'GET', `/api/play/${grant}/master.m3u8`);
    expect(allowed.status).toBe(200);
  });

  it('still plays a staff grant for the same video', async () => {
    const ctx = await readyPack();
    const grant = await signGrant(
      {
        sub: `user:${ctx.member.user.id}`,
        videoId: ctx.video.videoId,
        versionId: ctx.video.versionId,
        exp: START + 300_000,
      },
      SECRET,
    );
    const res = await call(ctx.app, 'GET', `/api/play/${grant}/master.m3u8`);
    expect(res.status).toBe(200);
  });
});
