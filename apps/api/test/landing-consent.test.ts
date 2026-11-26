import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { anonymizePipelineRuns, LANDING_CONSENT_POLICY_VERSION } from '@vision/core';
import { call } from './helpers.js';
import {
  cookiePair,
  createDraft,
  eventCount,
  landingContext,
  readJson,
  resetLandingDb,
  seedVideo,
  START,
  type CreatedPack,
  type RecordedVisit,
  type VisitList,
} from './landing-helpers.js';

beforeEach(resetLandingDb);

describe('landing pack create', () => {
  it('stores a draft bound to one video and does not run anonymise', async () => {
    const { app, deps, member } = await landingContext();
    const { videoId } = await seedVideo(deps, member.user.id);
    const runs = anonymizePipelineRuns();
    const res = await createDraft(app, member.cookie, videoId, 'northwind-intro', true);
    expect(res.status).toBe(201);
    const body = await readJson<CreatedPack>(res);
    expect(body).toMatchObject({
      slug: 'northwind-intro',
      status: 'draft',
      videoId,
      anonymize: { requested: true, pipeline: 'not_run' },
    });
    expect(anonymizePipelineRuns()).toBe(runs);
    expect(deps.media).toMatchObject({ started: [] });
    expect(deps.workflow).toMatchObject({ started: [] });
    const row = await env.DB.prepare(
      'SELECT anonymize, status, video_id FROM landing_packs WHERE id = ?',
    )
      .bind(body.id)
      .first<{ anonymize: number; status: string; video_id: string }>();
    expect(row).toEqual({ anonymize: 1, status: 'draft', video_id: videoId });
  });

  it('refuses HTML, a mismatched video block, a deleted video, and a signed-out caller', async () => {
    const { app, deps, member } = await landingContext();
    const { videoId } = await seedVideo(deps, member.user.id);
    const html = await call(app, 'POST', '/api/landings', {
      cookie: member.cookie,
      json: {
        videoId,
        slug: 'northwind-html',
        anonymize: false,
        document: { version: 1, blocks: [{ type: 'html', html: '<h1>Hi</h1>' }] },
      },
    });
    expect(html.status).toBe(400);
    const other = '01ARZ3NDEKTSV4RRFFQ69G5FAW';
    const mismatch = await createDraft(app, member.cookie, videoId, 'northwind-mismatch');
    const mismatchBody = await readJson<CreatedPack>(mismatch);
    expect(mismatch.status).toBe(201);
    const swapped = await call(app, 'POST', '/api/landings', {
      cookie: member.cookie,
      json: {
        videoId,
        slug: 'northwind-swap',
        anonymize: false,
        document: {
          version: 1,
          blocks: [
            { type: 'hero', headline: 'Northwind intro' },
            { type: 'video', videoId: other },
            { type: 'cta', label: 'Talk to us', href: 'https://example.com/northwind' },
          ],
        },
      },
    });
    expect(swapped.status).toBe(400);
    const deletedVideo = await seedVideo(deps, member.user.id, 'deleted');
    const deleted = await createDraft(app, member.cookie, deletedVideo.videoId, 'northwind-gone');
    expect(deleted.status).toBe(404);
    const anon = await createDraft(app, '', videoId, 'northwind-anon');
    expect(anon.status).toBe(401);
    const packs = await env.DB.prepare('SELECT COUNT(*) AS n FROM landing_packs').first<{
      n: number;
    }>();
    expect(Number(packs?.n)).toBe(1);
    expect(mismatchBody.status).toBe('draft');
  });

  it('does not publish a video that is still processing', async () => {
    const { app, deps, member } = await landingContext();
    const { videoId } = await seedVideo(deps, member.user.id, 'processing');
    const created = await createDraft(app, member.cookie, videoId, 'northwind-draft');
    expect(created.status).toBe(201);
    const body = await readJson<CreatedPack>(created);
    const published = await call(app, 'POST', `/api/landings/${body.id}/publish`, {
      cookie: member.cookie,
    });
    expect(published.status).toBe(409);
    const pub = await call(app, 'GET', '/api/public/l/northwind-draft');
    expect(pub.status).toBe(404);
  });
});

describe('landing consent gate', () => {
  async function publishedPack() {
    const ctx = await landingContext();
    const { videoId } = await seedVideo(ctx.deps, ctx.member.user.id);
    const created = await createDraft(ctx.app, ctx.member.cookie, videoId, 'northwind-intro');
    const pack = await readJson<CreatedPack>(created);
    const published = await call(ctx.app, 'POST', `/api/landings/${pack.id}/publish`, {
      cookie: ctx.member.cookie,
    });
    expect(published.status).toBe(200);
    return { ...ctx, packId: pack.id, videoId };
  }

  async function choose(
    app: Awaited<ReturnType<typeof landingContext>>['app'],
    analytics: boolean,
    email = 'ada@example.com',
  ) {
    return call(app, 'POST', '/api/public/l/northwind-intro/consent', {
      json: { email, analytics, policyVersion: LANDING_CONSENT_POLICY_VERSION },
    });
  }

  it('stores no visit without a choice, after a refusal, or when the latest choice is a refusal', async () => {
    const { app, member, packId } = await publishedPack();
    const empty = await call(app, 'GET', `/api/landings/${packId}/events`, {
      cookie: member.cookie,
    });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ events: [] });

    const unauthenticated = await call(app, 'POST', '/api/public/l/northwind-intro/events', {
      json: { type: 'view' },
    });
    expect(unauthenticated.status).toBe(401);
    expect(await eventCount()).toBe(0);

    const refused = await choose(app, false);
    expect(refused.status).toBe(200);
    expect(await eventCount()).toBe(0);
    const afterRefusal = await call(app, 'POST', '/api/public/l/northwind-intro/events', {
      cookie: cookiePair(refused),
      json: { type: 'view' },
    });
    expect(afterRefusal.status).toBe(403);
    expect(await eventCount()).toBe(0);

    const allowed = await choose(app, true);
    expect(await eventCount()).toBe(0);
    const withdrawn = await choose(app, false);
    const still = await call(app, 'POST', '/api/public/l/northwind-intro/events', {
      cookie: cookiePair(allowed),
      json: { type: 'view' },
    });
    expect(still.status).toBe(403);
    const again = await call(app, 'POST', '/api/public/l/northwind-intro/events', {
      cookie: cookiePair(withdrawn),
      json: { type: 'play' },
    });
    expect(again.status).toBe(400);
    expect(await eventCount()).toBe(0);
    const listed = await call(app, 'GET', `/api/landings/${packId}/events`, {
      cookie: member.cookie,
    });
    expect(await listed.json()).toEqual({ events: [] });
  });

  it('records who, when and which pack after an allow, and a later allow wins', async () => {
    const { app, member, packId } = await publishedPack();
    const refused = await choose(app, false, 'ada@example.com');
    const allowed = await choose(app, true, 'ada@example.com');
    expect(await eventCount()).toBe(0);
    const recorded = await call(app, 'POST', '/api/public/l/northwind-intro/events', {
      cookie: cookiePair(refused),
      json: { type: 'view' },
    });
    expect(recorded.status).toBe(201);
    const body = await readJson<RecordedVisit>(recorded);
    expect(body.recorded).toBe(true);
    expect(body.event).toMatchObject({
      packId,
      visitorId: body.event.visitorId,
      occurredAt: START,
    });
    expect(body.event).not.toHaveProperty('email');
    expect(body.event).not.toHaveProperty('watchedMs');
    const second = await call(app, 'POST', '/api/public/l/northwind-intro/events', {
      cookie: cookiePair(allowed),
      json: { type: 'view' },
    });
    expect(second.status).toBe(201);
    expect(await eventCount()).toBe(2);
    const listed = await call(app, 'GET', `/api/landings/${packId}/events`, {
      cookie: member.cookie,
    });
    const events = (await readJson<VisitList>(listed)).events;
    expect(events).toHaveLength(2);
    const first = events[0];
    if (!first) throw new Error('missing visit');
    expect(first).toMatchObject({
      packId,
      email: 'ada@example.com',
      occurredAt: START,
    });
    expect(Object.keys(first).sort()).toEqual(['email', 'id', 'occurredAt', 'packId', 'visitorId']);
  });
});
