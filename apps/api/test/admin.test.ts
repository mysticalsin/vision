import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectCustomers,
  frameKey,
  newId,
  posterKey,
  safeFilename,
  versionSourceKey,
  type Workflow,
} from '@vision/core';
import {
  adminVideos,
  detectionsRepo,
  createDb,
  createPipelineStore,
  notifications,
  schema,
  videos,
} from '@vision/db';
import { MemorySearchIndex } from '@vision/cf';
import { call, recordingWorkflow, signedIn, testApp, testConfig, testDeps } from './helpers.js';

const START = 1_700_000_000_000;
const db = createDb(env.DB);

beforeEach(async () => {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'notifications',
      'audit_log',
      'share_items',
      'shares',
      'video_customers',
      'video_use_cases',
      'detections',
      'search_chunks',
      'video_analysis',
      'source_files',
      'upload_aborts',
      'uploads',
      'video_versions',
      'videos',
      'customers',
      'ignored_orgs',
      'settings',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare(`DELETE FROM taxonomy_terms WHERE id NOT LIKE '01JSEED%'`),
    env.DB.prepare(`DELETE FROM allowed_domains WHERE domain NOT IN ('mantu.com', 'amaris.com')`),
  ]);
});

// ------------------------------------------------------------------ helpers

async function setup(overrides: Parameters<typeof testDeps>[0] = {}) {
  const search = new MemorySearchIndex();
  const workflow = recordingWorkflow();
  const deps = testDeps({ search, workflow, ...overrides });
  const app = testApp(deps);
  const admin = await signedIn(deps, 'admin');
  const member = await signedIn(deps, 'member');
  return { app, deps, search, workflow, admin, member };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

interface SeedDetection {
  text?: string;
  status?: 'pending' | 'confirmed' | 'dismissed';
  matchedCustomerId?: string | null;
  frame?: number | null;
}

/** A video with one version. Defaults: a needs_review video with a needs_review version. */
async function seedVideo(
  ctx: Ctx,
  opts: {
    title?: string;
    videoStatus?: 'processing' | 'needs_review' | 'published' | 'archived';
    section?: 'customers' | 'anonymised' | null;
    versionStatus?: 'processing' | 'needs_review' | 'ready' | 'failed';
    published?: boolean;
    detections?: SeedDetection[];
  } = {},
) {
  const videoId = newId(START);
  const versionId = newId(START);
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: opts.title ?? 'Invoice matching',
    sourceKey: `videos/${videoId}/versions/${versionId}/source/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ctx.admin.user.id,
    at: START,
  });
  await env.DB.prepare(`UPDATE video_versions SET status = ?, poster_key = ? WHERE id = ?`)
    .bind(opts.versionStatus ?? 'needs_review', posterKey(videoId, versionId), versionId)
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = ?, section = ?, published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(
      opts.videoStatus ?? 'needs_review',
      opts.section ?? null,
      opts.published ? versionId : null,
      opts.published ? START : null,
      videoId,
    )
    .run();
  const detectionIds: string[] = [];
  for (const [i, d] of (opts.detections ?? []).entries()) {
    const id = newId(START + i);
    detectionIds.push(id);
    await db.insert(schema.detections).values({
      id,
      versionId,
      videoId,
      text: d.text ?? 'Globex',
      normalized: (d.text ?? 'Globex').toLowerCase(),
      matchedCustomerId: d.matchedCustomerId ?? null,
      source: 'screen',
      startMs: 1000 * i,
      frameKey: d.frame === null ? null : frameKey(videoId, versionId, d.frame ?? i),
      confidence: 0.9,
      status: d.status ?? 'pending',
    });
  }
  return { videoId, versionId, detectionIds };
}

async function seedCustomer(name: string, aliases: string[] = []) {
  const id = newId(START);
  await db.insert(schema.customers).values({ id, name, aliases, createdAt: START });
  return id;
}

const rows = async <T = Record<string, unknown>>(sql: string, ...binds: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...binds)
      .all<T>()
  ).results;
const one = async <T = Record<string, unknown>>(sql: string, ...binds: unknown[]) =>
  (await rows<T>(sql, ...binds))[0];
const audits = (action: string) => rows('SELECT * FROM audit_log WHERE action = ?', action);
const count = async (table: string) =>
  (await one<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))?.n;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: response bodies are asserted field by field
async function json<T = Record<string, any>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

const publish = (ctx: Ctx, videoId: string, body: Record<string, unknown>) =>
  call(ctx.app, 'POST', `/api/admin/videos/${videoId}/publish`, {
    cookie: ctx.admin.cookie,
    json: body,
  });

// ------------------------------------------------------------------ review payload

describe('review payload', () => {
  it('returns video, version, analysis, detections with frame URLs, and suggestions matched to taxonomy', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME Logistics');
    const { videoId, versionId, detectionIds } = await seedVideo(ctx, {
      detections: [
        { text: 'ACME', matchedCustomerId: acme, frame: 3 },
        { text: 'Globex', frame: null },
      ],
    });
    await db.insert(schema.taxonomyTerms).values([
      { id: newId(START), kind: 'offer', name: 'Audit', slug: 'audit', createdAt: START },
      { id: newId(START), kind: 'use_case', name: 'Finance', slug: 'finance', createdAt: START },
    ]);
    await db.insert(schema.videoAnalysis).values({
      versionId,
      transcript: [{ startMs: 0, endMs: 1000, text: 'Hello' }],
      ocr: [],
      summary: 'Sum',
      chapters: [{ startMs: 0, title: 'Intro' }],
      suggestions: {
        title: 'Invoice matching',
        serviceLine: 'Data & AI',
        offer: 'audit',
        useCases: ['Finance', 'Unknown'],
      },
      languageDetected: 'en',
      createdAt: START,
    });

    const res = await call(ctx.app, 'GET', `/api/admin/videos/${videoId}/review`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.video.id).toBe(videoId);
    expect(body.version.id).toBe(versionId);
    expect(body.analysis.summary).toBe('Sum');
    expect(body.detections.map((d: { id: string }) => d.id)).toEqual(detectionIds);
    expect(body.detections[0]).toMatchObject({
      matchedCustomerName: 'ACME Logistics',
      status: 'pending',
      frameUrl: `/api/admin/versions/${versionId}/frames/3`,
    });
    expect(body.detections[1].frameUrl).toBeNull();
    expect(body.suggestions).toMatchObject({
      title: 'Invoice matching',
      serviceLineId: '01JSEED00000000000000DATA0',
      offerId: expect.any(String),
      useCaseIds: [expect.any(String)],
    });
  });

  it("defaults to the current version, honours ?versionId and rejects another video's version", async () => {
    const ctx = await setup();
    const a = await seedVideo(ctx);
    const b = await seedVideo(ctx);
    const own = await call(
      ctx.app,
      'GET',
      `/api/admin/videos/${a.videoId}/review?versionId=${a.versionId}`,
      {
        cookie: ctx.admin.cookie,
      },
    );
    expect(own.status).toBe(200);
    const foreign = await call(
      ctx.app,
      'GET',
      `/api/admin/videos/${a.videoId}/review?versionId=${b.versionId}`,
      {
        cookie: ctx.admin.cookie,
      },
    );
    expect(foreign.status).toBe(404);
    const bad = await call(ctx.app, 'GET', `/api/admin/videos/${a.videoId}/review?versionId=nope`, {
      cookie: ctx.admin.cookie,
    });
    expect(bad.status).toBe(400);
  });

  it("streams a frame and the poster from the version's own storage prefix, privately cached", async () => {
    const ctx = await setup();
    const { videoId, versionId } = await seedVideo(ctx);
    await env.BUCKET.put(frameKey(videoId, versionId, 2), new Uint8Array([1, 2, 3]), {
      httpMetadata: { contentType: 'image/jpeg' },
    });
    await env.BUCKET.put(posterKey(videoId, versionId), new Uint8Array([9]), {
      httpMetadata: { contentType: 'image/jpeg' },
    });
    // Another video's frame with the same index must stay unreachable through this version.
    const other = await seedVideo(ctx);
    await env.BUCKET.put(frameKey(other.videoId, other.versionId, 5), new Uint8Array([7]));

    const frame = await call(ctx.app, 'GET', `/api/admin/versions/${versionId}/frames/2`, {
      cookie: ctx.admin.cookie,
    });
    expect(frame.status).toBe(200);
    expect(frame.headers.get('Cache-Control')).toBe('private, max-age=300');
    expect(frame.headers.get('Content-Type')).toBe('image/jpeg');
    expect([...new Uint8Array(await frame.arrayBuffer())]).toEqual([1, 2, 3]);

    const poster = await call(ctx.app, 'GET', `/api/admin/versions/${versionId}/poster`, {
      cookie: ctx.admin.cookie,
    });
    expect([...new Uint8Array(await poster.arrayBuffer())]).toEqual([9]);

    for (const path of [
      `/api/admin/versions/${versionId}/frames/5`,
      `/api/admin/versions/${versionId}/frames/x`,
      `/api/admin/versions/${versionId}/frames/-1`,
      `/api/admin/versions/${newId(START)}/frames/2`,
    ]) {
      expect((await call(ctx.app, 'GET', path, { cookie: ctx.admin.cookie })).status).toBe(404);
    }
  });

  it('refuses a poster key outside the version prefix', async () => {
    const ctx = await setup();
    const { versionId } = await seedVideo(ctx);
    await env.BUCKET.put('sources/elsewhere/secret.jpg', new Uint8Array([1]));
    await env.DB.prepare('UPDATE video_versions SET poster_key = ? WHERE id = ?')
      .bind('sources/elsewhere/secret.jpg', versionId)
      .run();
    const res = await call(ctx.app, 'GET', `/api/admin/versions/${versionId}/poster`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(404);
  });
});

// ------------------------------------------------------------------ detections

describe('resolving detections', () => {
  const resolve = (ctx: Ctx, id: string, json: unknown) =>
    call(ctx.app, 'POST', `/api/admin/detections/${id}/resolve`, {
      cookie: ctx.admin.cookie,
      json,
    });

  it('confirms against an existing customer, optionally remembering an alias', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME Logistics', ['ACME']);
    const { detectionIds } = await seedVideo(ctx, { detections: [{ text: 'Acme Logistique' }] });

    const res = await resolve(ctx, detectionIds[0]!, {
      action: 'confirm',
      customerId: acme,
      addAlias: 'Acme Logistique',
    });
    expect(res.status).toBe(200);
    expect((await json(res)).detection).toMatchObject({
      status: 'confirmed',
      matchedCustomerId: acme,
      matchedCustomerName: 'ACME Logistics',
    });
    const customer = await one<{ aliases: string }>(
      'SELECT aliases FROM customers WHERE id = ?',
      acme,
    );
    expect(JSON.parse(customer!.aliases)).toEqual(['ACME', 'Acme Logistique']);
    const detection = await one('SELECT * FROM detections WHERE id = ?', detectionIds[0]);
    expect(detection).toMatchObject({ status: 'confirmed', resolved_by: ctx.admin.user.id });
    expect(await audits('detection.confirm')).toHaveLength(1);
  });

  it('does not duplicate an alias the customer already has', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME Logistics', ['ACME']);
    const { detectionIds } = await seedVideo(ctx, { detections: [{ text: 'acme' }] });
    await resolve(ctx, detectionIds[0]!, { action: 'confirm', customerId: acme, addAlias: 'Acme' });
    const customer = await one<{ aliases: string }>(
      'SELECT aliases FROM customers WHERE id = ?',
      acme,
    );
    expect(JSON.parse(customer!.aliases)).toEqual(['ACME']);
  });

  it('creates a customer on confirm, keeping the detected text as an alias when it differs', async () => {
    const ctx = await setup();
    const { detectionIds } = await seedVideo(ctx, { detections: [{ text: 'Globex Ltd' }] });
    const res = await resolve(ctx, detectionIds[0]!, {
      action: 'confirm',
      newCustomerName: '  Globex Corporation  ',
    });
    expect(res.status).toBe(200);
    const customer = await one<{ id: string; name: string; aliases: string; created_by: string }>(
      'SELECT * FROM customers',
    );
    expect(customer).toMatchObject({ name: 'Globex Corporation', created_by: ctx.admin.user.id });
    expect(JSON.parse(customer!.aliases)).toEqual(['Globex Ltd']);
    expect(await one('SELECT matched_customer_id FROM detections')).toEqual({
      matched_customer_id: customer!.id,
    });
    const [log] = await audits('detection.confirm');
    expect(JSON.parse(log!.metadata as string)).toMatchObject({ newCustomer: true });
  });

  it('refuses a new customer that duplicates an existing name or alias (409 with the existing id)', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME Logistics', ['ACME']);
    const { detectionIds } = await seedVideo(ctx, { detections: [{ text: 'Acme' }] });
    const res = await resolve(ctx, detectionIds[0]!, {
      action: 'confirm',
      newCustomerName: 'acme',
    });
    expect(res.status).toBe(409);
    expect((await json(res)).error.details).toEqual({ customerId: acme });
    expect(await count('customers')).toBe(1);
    expect(await audits('detection.confirm')).toHaveLength(0);
  });

  it('rejects ambiguous or malformed bodies and unknown customers', async () => {
    const ctx = await setup();
    const { detectionIds } = await seedVideo(ctx, { detections: [{}] });
    const id = detectionIds[0]!;
    expect((await resolve(ctx, id, { action: 'confirm' })).status).toBe(400);
    expect(
      (
        await resolve(ctx, id, {
          action: 'confirm',
          customerId: newId(START),
          newCustomerName: 'X',
        })
      ).status,
    ).toBe(400);
    expect((await resolve(ctx, id, { action: 'dismiss' })).status).toBe(400);
    expect((await resolve(ctx, id, { action: 'dismiss', reason: '' })).status).toBe(400);
    expect((await resolve(ctx, id, { action: 'dismiss', reason: 'x'.repeat(501) })).status).toBe(
      400,
    );
    expect((await resolve(ctx, id, { action: 'confirm', customerId: newId(START) })).status).toBe(
      404,
    );
    expect((await resolve(ctx, newId(START), { action: 'dismiss', reason: 'x' })).status).toBe(404);
  });

  it('dismisses with a reason; ignoreForever adds the normalised name once and the next pipeline run skips it', async () => {
    const ctx = await setup();
    const { detectionIds } = await seedVideo(ctx, {
      detections: [{ text: 'Initech GmbH' }, { text: 'Initech' }],
    });

    const before = detectCustomers({
      transcript: [],
      screen: [],
      llmOrgs: [{ name: 'Initech GmbH', source: 'screen', ms: 1, isLikelyCustomer: true }],
      customers: [],
      ignored: await createPipelineStore(db).loadIgnored(),
    });
    expect(before).toHaveLength(1);

    const res = await resolve(ctx, detectionIds[0]!, {
      action: 'dismiss',
      reason: 'Our software vendor',
      ignoreForever: true,
    });
    expect(res.status).toBe(200);
    expect((await json(res)).detection).toMatchObject({
      status: 'dismissed',
      resolutionNote: 'Our software vendor',
    });
    const ignored = await rows<{ name: string; normalized: string; reason: string }>(
      'SELECT * FROM ignored_orgs',
    );
    expect(ignored).toHaveLength(1);
    expect(ignored[0]).toMatchObject({
      name: 'Initech GmbH',
      normalized: 'initech',
      reason: 'Our software vendor',
    });

    // A second detection of the same organisation: the existing entry is left alone (no conflict, no duplicate).
    const again = await resolve(ctx, detectionIds[1]!, {
      action: 'dismiss',
      reason: 'Same vendor',
      ignoreForever: true,
    });
    expect(again.status).toBe(200);
    expect(await count('ignored_orgs')).toBe(1);

    const after = detectCustomers({
      transcript: [],
      screen: [],
      llmOrgs: [{ name: 'Initech GmbH', source: 'screen', ms: 1, isLikelyCustomer: true }],
      customers: [],
      ignored: await createPipelineStore(db).loadIgnored(),
    });
    expect(after).toEqual([]);
    expect(await audits('detection.dismiss')).toHaveLength(2);
  });

  it('never allows ignoreForever for a known customer (409) and leaves the detection pending', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME Logistics', ['ACME']);
    const { detectionIds } = await seedVideo(ctx, {
      detections: [
        { text: 'ACME', matchedCustomerId: acme },
        { text: 'Acme Logistics', matchedCustomerId: null },
      ],
    });
    for (const id of detectionIds) {
      const res = await resolve(ctx, id, {
        action: 'dismiss',
        reason: 'vendor',
        ignoreForever: true,
      });
      expect(res.status).toBe(409);
    }
    expect(await count('ignored_orgs')).toBe(0);
    expect(await rows('SELECT status FROM detections')).toEqual([
      { status: 'pending' },
      { status: 'pending' },
    ]);
    // A plain dismissal (no ignore) of a known customer's mention is still the admin's call.
    expect(
      (await resolve(ctx, detectionIds[0]!, { action: 'dismiss', reason: 'a competitor of ACME' }))
        .status,
    ).toBe(200);
  });

  it('refuses to change detections of a version still processing or of the published version', async () => {
    const ctx = await setup();
    const processing = await seedVideo(ctx, { versionStatus: 'processing', detections: [{}] });
    const res1 = await resolve(ctx, processing.detectionIds[0]!, {
      action: 'dismiss',
      reason: 'x',
    });
    expect(res1.status).toBe(409);

    const live = await seedVideo(ctx, {
      videoStatus: 'published',
      section: 'customers',
      versionStatus: 'ready',
      published: true,
      detections: [{ status: 'confirmed' }],
    });
    const res2 = await resolve(ctx, live.detectionIds[0]!, { action: 'dismiss', reason: 'x' });
    expect(res2.status).toBe(409);
    expect(await one('SELECT status FROM detections WHERE id = ?', live.detectionIds[0])).toEqual({
      status: 'confirmed',
    });
  });
});

// ------------------------------------------------------------------ publish

describe('publish', () => {
  it('blocks while any detection is pending, listing the reasons', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const { videoId } = await seedVideo(ctx, {
      detections: [{ status: 'confirmed', matchedCustomerId: acme }, { status: 'pending' }],
    });
    for (const body of [
      { section: 'customers' },
      { section: 'anonymised', noCustomerConfirmed: true },
    ]) {
      const res = await publish(ctx, videoId, body);
      expect(res.status).toBe(409);
      expect((await json(res)).error.details.reasons.join(' ')).toContain('pending');
    }
    expect(await one('SELECT status, section, published_version_id FROM videos')).toEqual({
      status: 'needs_review',
      section: null,
      published_version_id: null,
    });
    expect(await audits('video.publish')).toHaveLength(0);
  });

  it('Anonymised needs noCustomerConfirmed, and never with a confirmed customer', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const clean = await seedVideo(ctx, { detections: [{ status: 'dismissed' }] });
    expect((await publish(ctx, clean.videoId, { section: 'anonymised' })).status).toBe(409);
    expect(
      (await publish(ctx, clean.videoId, { section: 'anonymised', noCustomerConfirmed: false }))
        .status,
    ).toBe(409);

    const named = await seedVideo(ctx, {
      detections: [{ status: 'confirmed', matchedCustomerId: acme }],
    });
    expect(
      (await publish(ctx, named.videoId, { section: 'anonymised', noCustomerConfirmed: true }))
        .status,
    ).toBe(409);
    expect(await rows("SELECT id FROM videos WHERE status = 'published'")).toEqual([]);
  });

  it('Customers needs a confirmed customer', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx, { detections: [{ status: 'dismissed' }] });
    const res = await publish(ctx, videoId, { section: 'customers' });
    expect(res.status).toBe(409);
    expect((await json(res)).error.details.reasons.join(' ')).toContain('confirmed customer');
  });

  it('publishes into Customers in one step: status, section, version, time, customers, audit', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const globex = await seedCustomer('Globex');
    const { videoId, versionId } = await seedVideo(ctx, {
      detections: [
        { status: 'confirmed', matchedCustomerId: acme },
        { status: 'confirmed', matchedCustomerId: acme },
        { status: 'confirmed', matchedCustomerId: globex },
        { status: 'dismissed' },
      ],
    });
    // Stale links from an earlier publish are replaced, not accumulated.
    await env.DB.prepare('INSERT INTO video_customers (video_id, customer_id) VALUES (?, ?)')
      .bind(videoId, await seedCustomer('Stale'))
      .run();

    const res = await publish(ctx, videoId, { section: 'customers' });
    expect(res.status).toBe(200);
    expect(
      await one(
        'SELECT status, section, published_version_id, published_at, archived_at FROM videos',
      ),
    ).toEqual({
      status: 'published',
      section: 'customers',
      published_version_id: versionId,
      published_at: START,
      archived_at: null,
    });
    expect(await one('SELECT status FROM video_versions')).toEqual({ status: 'ready' });
    const linked = (
      await rows<{ customer_id: string }>('SELECT customer_id FROM video_customers')
    ).map((r) => r.customer_id);
    expect(linked.sort()).toEqual([acme, globex].sort());
    const [log] = await audits('video.publish');
    expect(log).toMatchObject({
      actor_id: ctx.admin.user.id,
      target_type: 'video',
      target_id: videoId,
    });
    expect(JSON.parse(log!.metadata as string)).toMatchObject({ section: 'customers', versionId });
  });

  it('publishes into Anonymised when all detections are dismissed and the admin confirms', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx, { detections: [{ status: 'dismissed' }] });
    await env.DB.prepare('UPDATE videos SET synthetic = 1 WHERE id = ?').bind(videoId).run();
    const res = await publish(ctx, videoId, { section: 'anonymised', noCustomerConfirmed: true });
    expect(res.status).toBe(200);
    expect(await one('SELECT status, section FROM videos')).toEqual({
      status: 'published',
      section: 'anonymised',
    });
    expect(await count('video_customers')).toBe(0);
  });

  it('refuses a version that is failed or processing, and a version of another video', async () => {
    const ctx = await setup();
    const failed = await seedVideo(ctx, { versionStatus: 'failed' });
    expect(
      (await publish(ctx, failed.videoId, { section: 'anonymised', noCustomerConfirmed: true }))
        .status,
    ).toBe(409);
    const other = await seedVideo(ctx);
    const res = await publish(ctx, failed.videoId, {
      section: 'anonymised',
      noCustomerConfirmed: true,
      versionId: other.versionId,
    });
    expect(res.status).toBe(404);
  });

  it('re-checks the rules inside the database: a pending detection the caller did not see blocks the publish', async () => {
    const ctx = await setup();
    const { videoId, versionId } = await seedVideo(ctx, { detections: [{ status: 'pending' }] });
    const video = (await videos.findById(db, videoId))!;
    // The caller (stale view) believes everything is resolved.
    const result = await adminVideos.publish(db, {
      video,
      versionId,
      section: 'anonymised',
      at: START,
      audit: { actorType: 'user', actorId: ctx.admin.user.id, action: 'video.publish', at: START },
    });
    expect(result).toBeNull();
    expect(await one('SELECT status, section, published_version_id FROM videos')).toEqual({
      status: 'needs_review',
      section: null,
      published_version_id: null,
    });
    expect(await one('SELECT status FROM video_versions')).toEqual({ status: 'needs_review' });
    expect(await audits('video.publish')).toEqual([]);
  });

  it('a confirmed customer the caller did not see blocks an Anonymised publish', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const { videoId, versionId } = await seedVideo(ctx, {
      detections: [{ status: 'confirmed', matchedCustomerId: acme }],
    });
    const video = (await videos.findById(db, videoId))!;
    const result = await adminVideos.publish(db, {
      video,
      versionId,
      section: 'anonymised',
      at: START,
      audit: { actorType: 'user', actorId: ctx.admin.user.id, action: 'video.publish', at: START },
    });
    expect(result).toBeNull();
    expect(await one('SELECT status FROM videos')).toEqual({ status: 'needs_review' });
  });

  it('publishing a newer version keeps the old version row (history)', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const first = await seedVideo(ctx, {
      videoStatus: 'published',
      section: 'customers',
      versionStatus: 'ready',
      published: true,
      detections: [{ status: 'confirmed', matchedCustomerId: acme }],
    });
    const v2 = newId(START + 5);
    await env.DB.prepare(
      `INSERT INTO video_versions (id, video_id, number, status, created_at) VALUES (?, ?, 2, 'needs_review', ?)`,
    )
      .bind(v2, first.videoId, START + 5)
      .run();
    await env.DB.prepare('UPDATE videos SET current_version_id = ? WHERE id = ?')
      .bind(v2, first.videoId)
      .run();
    await db.insert(schema.detections).values({
      id: newId(START),
      versionId: v2,
      videoId: first.videoId,
      text: 'ACME',
      normalized: 'acme',
      matchedCustomerId: acme,
      source: 'speech',
      status: 'confirmed',
    });
    const res = await publish(ctx, first.videoId, { section: 'customers' });
    expect(res.status).toBe(200);
    expect(await one('SELECT status, published_version_id, archived_at FROM videos')).toEqual({
      status: 'published',
      published_version_id: v2,
      archived_at: null,
    });
    expect(await rows('SELECT number, status FROM video_versions ORDER BY number')).toEqual([
      { number: 1, status: 'ready' },
      { number: 2, status: 'ready' },
    ]);
  });

  it('refuses to publish an archived video: unarchive explicitly first', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const { videoId } = await seedVideo(ctx, {
      videoStatus: 'archived',
      section: 'customers',
      versionStatus: 'ready',
      published: true,
      detections: [{ status: 'confirmed', matchedCustomerId: acme }],
    });
    const res = await publish(ctx, videoId, { section: 'customers' });
    expect(res.status).toBe(409);
    expect(await one('SELECT status FROM videos')).toEqual({ status: 'archived' });
    expect(await audits('video.publish')).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ reclassification

describe('reclassifying Anonymised to Customers', () => {
  /** A published Anonymised video plus a reviewed v2 that confirms a customer. */
  async function reclassifiable(ctx: Ctx) {
    const acme = await seedCustomer('ACME');
    const first = await seedVideo(ctx, {
      videoStatus: 'published',
      section: 'anonymised',
      versionStatus: 'ready',
      published: true,
    });
    const v2 = newId(START + 5);
    await env.DB.prepare(
      `INSERT INTO video_versions (id, video_id, number, status, created_at) VALUES (?, ?, 2, 'needs_review', ?)`,
    )
      .bind(v2, first.videoId, START + 5)
      .run();
    await env.DB.prepare('UPDATE videos SET current_version_id = ? WHERE id = ?')
      .bind(v2, first.videoId)
      .run();
    await db.insert(schema.detections).values({
      id: newId(START),
      versionId: v2,
      videoId: first.videoId,
      text: 'ACME',
      normalized: 'acme',
      matchedCustomerId: acme,
      source: 'speech',
      status: 'confirmed',
    });
    return first.videoId;
  }

  async function seedShare(
    videoId: string,
    createdBy: string,
    over: { revokedAt?: number; expiresAt?: number } = {},
  ) {
    const id = newId(START);
    await db.insert(schema.shares).values({
      id,
      tokenHash: `hash-${id}`,
      createdBy,
      expiresAt: over.expiresAt ?? null,
      revokedAt: over.revokedAt ?? null,
      createdAt: START,
    });
    await db.insert(schema.shareItems).values({ shareId: id, videoId, position: 0 });
    return id;
  }

  it('flags live shares only and notifies each creator and every admin once', async () => {
    const ctx = await setup();
    const otherAdmin = await signedIn(ctx.deps, 'admin');
    const staff = await signedIn(ctx.deps, 'member');
    const videoId = await reclassifiable(ctx);
    const live = await seedShare(videoId, staff.user.id);
    const neverExpires = await seedShare(videoId, ctx.admin.user.id, {
      expiresAt: START + 1_000_000,
    });
    const revoked = await seedShare(videoId, staff.user.id, { revokedAt: START - 1 });
    const expired = await seedShare(videoId, staff.user.id, { expiresAt: START - 1 });
    const unrelated = await seedShare((await seedVideo(ctx)).videoId, staff.user.id);

    const res = await publish(ctx, videoId, { section: 'customers' });
    expect(res.status).toBe(200);
    expect((await json(res)).flaggedShareIds.sort()).toEqual([live, neverExpires].sort());

    const flagged = await rows<{ id: string; flagged_at: number | null }>(
      'SELECT id, flagged_at FROM shares ORDER BY id',
    );
    const flaggedIds = flagged.filter((s) => s.flagged_at === START).map((s) => s.id);
    expect(flaggedIds.sort()).toEqual([live, neverExpires].sort());
    expect(
      flagged
        .filter((s) => [revoked, expired, unrelated].includes(s.id))
        .every((s) => s.flagged_at === null),
    ).toBe(true);

    const sent = await rows<{ user_id: string; payload: string }>(
      `SELECT user_id, payload FROM notifications WHERE kind = 'share_flagged'`,
    );
    const pairs = sent.map(
      (n) =>
        `${n.user_id}:${(JSON.parse(n.payload) as { shareId: string; videoId: string }).shareId}`,
    );
    const expected = [live, neverExpires].flatMap((shareId) =>
      [
        ...new Set([
          ctx.admin.user.id,
          otherAdmin.user.id,
          shareId === live ? staff.user.id : ctx.admin.user.id,
        ]),
      ].map((u) => `${u}:${shareId}`),
    );
    expect(pairs.sort()).toEqual(expected.sort());
    expect(JSON.parse(sent[0]!.payload)).toMatchObject({ videoId });
    // The member who created a flagged share is told; the members of unrelated shares are not.
    expect(sent.some((n) => n.user_id === staff.user.id)).toBe(true);
  });

  it('does not flag when the video was not Anonymised before, or when it goes Anonymised', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx, {
      videoStatus: 'published',
      section: 'customers',
      versionStatus: 'ready',
      published: true,
    });
    await seedShare(videoId, ctx.admin.user.id);
    const v2 = newId(START + 5);
    await env.DB.prepare(
      `INSERT INTO video_versions (id, video_id, number, status, created_at) VALUES (?, ?, 2, 'needs_review', ?)`,
    )
      .bind(v2, videoId, START + 5)
      .run();
    await env.DB.prepare('UPDATE videos SET current_version_id = ? WHERE id = ?')
      .bind(v2, videoId)
      .run();
    const res = await publish(ctx, videoId, { section: 'anonymised', noCustomerConfirmed: true });
    expect(res.status).toBe(200);
    expect(await count('notifications')).toBe(0);
    expect(await one('SELECT flagged_at FROM shares')).toEqual({ flagged_at: null });
  });
});

describe('notification de-duplication', () => {
  it('never stores the same (kind, user, payload) twice, even when inserted concurrently', async () => {
    const ctx = await setup();
    const make = () =>
      notifications.insertOnce(db, [
        {
          userId: ctx.admin.user.id,
          kind: 'share_flagged',
          payload: { shareId: 's1', videoId: 'v1' },
          at: START,
        },
        {
          userId: ctx.admin.user.id,
          kind: 'share_flagged',
          payload: { videoId: 'v1', shareId: 's1' },
          at: START + 1,
        },
      ]);
    const [a, b] = await Promise.all([make(), make()]);
    await db.batch([...a, ...b] as [(typeof a)[number], ...(typeof a)[number][]]);
    expect(await count('notifications')).toBe(1);
    await db.batch([
      ...((await notifications.insertOnce(db, [
        {
          userId: ctx.admin.user.id,
          kind: 'share_flagged',
          payload: { shareId: 's2', videoId: 'v1' },
          at: START,
        },
      ])) as [never]),
    ]);
    expect(await count('notifications')).toBe(2);
  });
});

// ------------------------------------------------------------------ videos: list, get, patch

describe('videos', () => {
  it('lists newest first with the current version state and pending count; paginates; filters; hides tombstones', async () => {
    const ctx = await setup();
    const a = await seedVideo(ctx, { title: 'Alpha 100%', detections: [{}, {}] });
    await new Promise((r) => setTimeout(r, 1));
    const b = await seedVideo(ctx, {
      title: 'Beta',
      videoStatus: 'published',
      section: 'customers',
      published: true,
    });
    await env.DB.prepare('UPDATE videos SET created_at = ? WHERE id = ?')
      .bind(START + 10, b.videoId)
      .run();
    const gone = await seedVideo(ctx, { title: 'Gone' });
    await env.DB.prepare(`UPDATE videos SET status = 'deleted' WHERE id = ?`)
      .bind(gone.videoId)
      .run();

    const page1 = await json(
      await call(ctx.app, 'GET', '/api/admin/videos?limit=1', { cookie: ctx.admin.cookie }),
    );
    expect(page1.items.map((v: { id: string }) => v.id)).toEqual([b.videoId]);
    expect(page1.nextCursor).toMatch(/^\d+:/);
    const page2 = await json(
      await call(ctx.app, 'GET', `/api/admin/videos?limit=1&cursor=${page1.nextCursor}`, {
        cookie: ctx.admin.cookie,
      }),
    );
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]).toMatchObject({
      id: a.videoId,
      pendingDetections: 2,
      currentVersion: { number: 1, status: 'needs_review' },
    });
    expect(page2.nextCursor).toBeNull();

    const byStatus = await json(
      await call(ctx.app, 'GET', '/api/admin/videos?status=published', {
        cookie: ctx.admin.cookie,
      }),
    );
    expect(byStatus.items.map((v: { id: string }) => v.id)).toEqual([b.videoId]);
    const search = await json(
      await call(ctx.app, 'GET', '/api/admin/videos?q=100%25', { cookie: ctx.admin.cookie }),
    );
    expect(search.items.map((v: { id: string }) => v.id)).toEqual([a.videoId]);
    const bad = await call(ctx.app, 'GET', '/api/admin/videos?cursor=zzz', {
      cookie: ctx.admin.cookie,
    });
    expect(bad.status).toBe(400);
  });

  it('gets a video with its versions, customers, use cases and sources; tombstones are 404', async () => {
    const ctx = await setup();
    const { videoId, versionId } = await seedVideo(ctx);
    const res = await json(
      await call(ctx.app, 'GET', `/api/admin/videos/${videoId}`, { cookie: ctx.admin.cookie }),
    );
    expect(res.video.id).toBe(videoId);
    expect(res.video.currentVersion).toEqual({ number: 1, status: 'needs_review', error: null });
    expect(res.versions).toMatchObject([{ id: versionId, number: 1 }]);
    const versionsRes = await json(
      await call(ctx.app, 'GET', `/api/admin/videos/${videoId}/versions`, {
        cookie: ctx.admin.cookie,
      }),
    );
    expect(versionsRes.items[0]).toMatchObject({ isCurrent: true, isPublished: false });

    await env.DB.prepare(`UPDATE videos SET status = 'deleted' WHERE id = ?`).bind(videoId).run();
    expect(
      (await call(ctx.app, 'GET', `/api/admin/videos/${videoId}`, { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(404);
    expect(
      (await call(ctx.app, 'GET', '/api/admin/videos/not-an-id', { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(404);
  });

  it('returns the failed version when the video row is still processing', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx, {
      title: 'Studio rehearsal',
      videoStatus: 'processing',
      versionStatus: 'failed',
    });
    await env.DB.prepare(`UPDATE video_versions SET error = ? WHERE video_id = ?`)
      .bind('Processing failed in step analyze', videoId)
      .run();
    const res = await json(
      await call(ctx.app, 'GET', `/api/admin/videos/${videoId}`, { cookie: ctx.admin.cookie }),
    );
    expect(res.video.status).toBe('processing');
    expect(res.video.currentVersion).toEqual({
      number: 1,
      status: 'failed',
      error: 'Processing failed in step analyze',
    });
  });

  it('reports per-video views, plays and how many screenings include it', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx, { videoStatus: 'published', published: true });
    const { videoId: other } = await seedVideo(ctx, { videoStatus: 'published', published: true });
    const detail = async () =>
      (
        await json(
          await call(ctx.app, 'GET', `/api/admin/videos/${videoId}`, { cookie: ctx.admin.cookie }),
        )
      ).engagement;
    expect(await detail()).toEqual({ views: 0, plays: 0, shares: 0 });

    const shareA = newId(START);
    const shareB = newId(START);
    for (const [id, vids] of [
      [shareA, [videoId, other]],
      [shareB, [videoId]],
    ] as const) {
      await env.DB.prepare(
        'INSERT INTO shares (id, token_hash, created_by, created_at) VALUES (?, ?, ?, ?)',
      )
        .bind(id, `h-${id}`, ctx.admin.user.id, START)
        .run();
      for (const [i, v] of vids.entries()) {
        await env.DB.prepare(
          'INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, ?)',
        )
          .bind(id, v, i)
          .run();
      }
    }
    const viewer = async (shareId: string, email: string) => {
      const id = newId(START);
      await env.DB.prepare(
        "INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES (?, ?, ?, 'client.com', 'invited', ?, ?)",
      )
        .bind(id, shareId, email, START, START)
        .run();
      return id;
    };
    const stat = (shareId: string, viewerId: string, video: string, opens: number, plays: number) =>
      env.DB.prepare(
        'INSERT INTO view_stats (share_id, viewer_id, video_id, opens, plays, last_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(shareId, viewerId, video, opens, plays, START)
        .run();
    const a1 = await viewer(shareA, 'a@client.com');
    const a2 = await viewer(shareA, 'b@client.com');
    const b1 = await viewer(shareB, 'a@client.com');
    await stat(shareA, a1, videoId, 2, 1);
    await stat(shareA, a2, videoId, 1, 1);
    await stat(shareB, b1, videoId, 4, 3);
    await stat(shareA, a1, other, 9, 9);

    expect(await detail()).toEqual({ views: 7, plays: 5, shares: 2 });
  });

  it('patches metadata, validating taxonomy kinds and replacing use cases; audited', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const uc = newId(START);
    const uc2 = newId(START + 1);
    const offer = newId(START + 2);
    const inactive = newId(START + 3);
    await db.insert(schema.taxonomyTerms).values([
      { id: uc, kind: 'use_case', name: 'Finance', slug: 'finance', createdAt: START },
      { id: uc2, kind: 'use_case', name: 'HR', slug: 'hr', createdAt: START },
      { id: offer, kind: 'offer', name: 'Audit', slug: 'audit', createdAt: START },
      { id: inactive, kind: 'use_case', name: 'Old', slug: 'old', active: false, createdAt: START },
    ]);
    const patch = (json: unknown) =>
      call(ctx.app, 'PATCH', `/api/admin/videos/${videoId}`, { cookie: ctx.admin.cookie, json });

    const ok = await patch({
      title: '  Better title ',
      description: 'About',
      serviceLineId: '01JSEED00000000000000DATA0',
      offerId: offer,
      useCaseIds: [uc, uc, uc2],
      expectedUpdatedAt: START,
      language: 'fr',
      ownerUserId: ctx.member.user.id,
    });
    expect(ok.status).toBe(200);
    const saved = await json<{ video: { updatedAt: number } }>(ok);
    expect(saved.video).toMatchObject({
      title: 'Better title',
      description: 'About',
      offerId: offer,
      language: 'fr',
      ownerUserId: ctx.member.user.id,
    });
    expect(
      (await rows<{ term_id: string }>('SELECT term_id FROM video_use_cases'))
        .map((r) => r.term_id)
        .sort(),
    ).toEqual([uc, uc2].sort());
    const replaced = await patch({ useCaseIds: [uc], expectedUpdatedAt: saved.video.updatedAt });
    expect(replaced.status).toBe(200);
    const afterCases = (await json<{ video: { updatedAt: number } }>(replaced)).video.updatedAt;
    expect(await rows('SELECT term_id FROM video_use_cases')).toEqual([{ term_id: uc }]);
    await patch({ description: null });
    expect(await one('SELECT description FROM videos')).toEqual({ description: null });

    expect((await patch({})).status).toBe(400);
    expect((await patch({ title: '' })).status).toBe(400);
    expect((await patch({ offerId: uc })).status).toBe(400); // wrong kind
    expect((await patch({ useCaseIds: [inactive], expectedUpdatedAt: afterCases })).status).toBe(
      400,
    ); // inactive
    expect((await patch({ serviceLineId: newId(START) })).status).toBe(400); // unknown
    expect((await patch({ ownerUserId: newId(START) })).status).toBe(400);
    expect(await audits('video.update')).toHaveLength(3);
  });

  it('gives one of two use-case patches the 409 and keeps the winner set', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const finance = newId(START);
    const people = newId(START + 1);
    await db.insert(schema.taxonomyTerms).values([
      { id: finance, kind: 'use_case', name: 'Finance', slug: 'finance-cas', createdAt: START },
      { id: people, kind: 'use_case', name: 'People', slug: 'people-cas', createdAt: START },
    ]);
    const detail = await call(ctx.app, 'GET', `/api/admin/videos/${videoId}`, {
      cookie: ctx.admin.cookie,
    });
    const seen = (await json<{ video: { updatedAt: number } }>(detail)).video.updatedAt;
    const patch = (ids: string[]) =>
      call(ctx.app, 'PATCH', `/api/admin/videos/${videoId}`, {
        cookie: ctx.admin.cookie,
        json: { useCaseIds: ids, expectedUpdatedAt: seen },
      });
    const [left, right] = await Promise.all([patch([finance]), patch([people])]);
    const statuses = [left.status, right.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const loser = left.status === 409 ? left : right;
    const winner = left.status === 200 ? [finance] : [people];
    expect(await json(loser)).toMatchObject({
      error: { code: 'conflict', message: 'Someone else changed this, reload' },
    });
    expect(
      (
        await rows<{ term_id: string }>(
          'SELECT term_id FROM video_use_cases WHERE video_id = ?',
          videoId,
        )
      )
        .map((r) => r.term_id)
        .sort(),
    ).toEqual(winner);
    expect(await audits('video.update')).toHaveLength(1);
  });

  it('keeps a title patch working and refuses use cases read before that title change', async () => {
    let now = START;
    const ctx = await setup({ clock: { now: () => now } });
    const { videoId } = await seedVideo(ctx);
    const finance = newId(START);
    await db
      .insert(schema.taxonomyTerms)
      .values([
        { id: finance, kind: 'use_case', name: 'Finance', slug: 'finance-title', createdAt: START },
      ]);
    const detail = await call(ctx.app, 'GET', `/api/admin/videos/${videoId}`, {
      cookie: ctx.admin.cookie,
    });
    const seen = (await json<{ video: { updatedAt: number } }>(detail)).video.updatedAt;
    now = START + 5_000;
    const title = await call(ctx.app, 'PATCH', `/api/admin/videos/${videoId}`, {
      cookie: ctx.admin.cookie,
      json: { title: 'Renamed story' },
    });
    expect(title.status).toBe(200);
    const stale = await call(ctx.app, 'PATCH', `/api/admin/videos/${videoId}`, {
      cookie: ctx.admin.cookie,
      json: { useCaseIds: [finance], expectedUpdatedAt: seen },
    });
    expect(stale.status).toBe(409);
    expect(await json(stale)).toMatchObject({
      error: { message: 'Someone else changed this, reload' },
    });
    expect(await rows('SELECT term_id FROM video_use_cases WHERE video_id = ?', videoId)).toEqual(
      [],
    );
    expect((await json<{ video: { title: string } }>(title)).video.title).toBe('Renamed story');
  });
});

// ------------------------------------------------------------------ archive

describe('archive and unarchive', () => {
  it('archives a published video and restores it; other states are 409', async () => {
    const ctx = await setup();
    const live = await seedVideo(ctx, {
      videoStatus: 'published',
      section: 'customers',
      versionStatus: 'ready',
      published: true,
    });
    const review = await seedVideo(ctx);
    const path = (id: string, verb: string) => `/api/admin/videos/${id}/${verb}`;

    expect(
      (await call(ctx.app, 'POST', path(review.videoId, 'archive'), { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(409);
    expect(
      (await call(ctx.app, 'POST', path(live.videoId, 'unarchive'), { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(409);

    const archived = await call(ctx.app, 'POST', path(live.videoId, 'archive'), {
      cookie: ctx.admin.cookie,
    });
    expect(archived.status).toBe(200);
    expect(await one('SELECT status, archived_at FROM videos WHERE id = ?', live.videoId)).toEqual({
      status: 'archived',
      archived_at: START,
    });
    expect(
      (await call(ctx.app, 'POST', path(live.videoId, 'archive'), { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(409);

    const restored = await call(ctx.app, 'POST', path(live.videoId, 'unarchive'), {
      cookie: ctx.admin.cookie,
    });
    expect(restored.status).toBe(200);
    expect(await one('SELECT status, archived_at FROM videos WHERE id = ?', live.videoId)).toEqual({
      status: 'published',
      archived_at: null,
    });
    expect(await audits('video.archive')).toHaveLength(1);
    expect(await audits('video.unarchive')).toHaveLength(1);
  });

  it('will not restore an archived video that never had a published version', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx, { videoStatus: 'archived' });
    const res = await call(ctx.app, 'POST', `/api/admin/videos/${videoId}/unarchive`, {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(409);
    expect(await audits('video.unarchive')).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ delete

describe('deleting a video', () => {
  async function richVideo(ctx: Ctx) {
    const acme = await seedCustomer('ACME');
    const v = await seedVideo(ctx, {
      title: 'Confidential demo',
      videoStatus: 'published',
      section: 'customers',
      versionStatus: 'ready',
      published: true,
      detections: [{ status: 'confirmed', matchedCustomerId: acme }],
    });
    await env.DB.prepare(
      `UPDATE videos SET description = 'secret', language = 'en', service_line_id = '01JSEED00000000000000DATA0' WHERE id = ?`,
    )
      .bind(v.videoId)
      .run();
    await env.DB.prepare('INSERT INTO video_customers (video_id, customer_id) VALUES (?, ?)')
      .bind(v.videoId, acme)
      .run();
    await db
      .insert(schema.videoAnalysis)
      .values({ versionId: v.versionId, summary: 'secret summary', createdAt: START });
    const chunkId = `${v.versionId}:s`;
    await db.insert(schema.searchChunks).values({
      id: chunkId,
      videoId: v.videoId,
      versionId: v.versionId,
      kind: 'summary',
      text: 'secret chunk',
    });
    await db.insert(schema.sourceFiles).values({
      id: newId(START),
      videoId: v.videoId,
      key: `sources/${v.videoId}/s1/raw.mov`,
      name: 'raw.mov',
      size: 3,
      createdAt: START,
    });
    await env.BUCKET.put(`videos/${v.videoId}/versions/${v.versionId}/source/a.mp4`, 'x');
    await env.BUCKET.put(`videos/${v.videoId}/versions/${v.versionId}/hls/720p/index.m3u8`, 'x');
    await env.BUCKET.put(`sources/${v.videoId}/s1/raw.mov`, 'x');
    await env.BUCKET.put(`videos/${v.videoId}x/keep.txt`, 'other video with a similar id prefix');
    await ctxSearch(ctx).upsert([
      { id: chunkId, videoId: v.videoId, vector: [1, 0] },
      { id: 'other-video:s', videoId: 'other-video', vector: [1, 0] },
    ]);
    const share = newId(START);
    await db
      .insert(schema.shares)
      .values({ id: share, tokenHash: 'h', createdBy: ctx.admin.user.id, createdAt: START });
    await db.insert(schema.shareItems).values({ shareId: share, videoId: v.videoId, position: 0 });
    return { ...v, share };
  }
  const ctxSearch = (ctx: Ctx) => ctx.search;

  it('requires the exact title', async () => {
    const ctx = await setup();
    const { videoId } = await richVideo(ctx);
    for (const confirm of ['', 'confidential demo', 'Confidential demo ']) {
      const res = await call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, {
        cookie: ctx.admin.cookie,
        json: { confirm },
      });
      expect(res.status).toBe(400);
    }
    expect(
      (await call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(400);
    expect(await one('SELECT status, title FROM videos')).toEqual({
      status: 'published',
      title: 'Confidential demo',
    });
    expect(await audits('video.delete')).toHaveLength(0);
  });

  it('removes pending aborts for that video, including when cleanup is repeated on a tombstone', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const other = newId(START);
    await env.DB.prepare(
      `INSERT INTO upload_aborts (id, key, r2_upload_id, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?)`,
    )
      .bind(
        'final',
        `videos/${videoId}/versions/ver/source/Talk.mp4`,
        'up-final',
        START,
        'source',
        `sources/${videoId}/src/raw.mov`,
        'up-source',
        START,
        'kept',
        `videos/${other}/versions/ver/source/Talk.mp4`,
        'up-kept',
        START,
      )
      .run();
    expect(
      (
        await call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, {
          cookie: ctx.admin.cookie,
          json: { confirm: 'Invoice matching' },
        })
      ).status,
    ).toBe(200);
    expect(
      (await rows<{ id: string }>('SELECT id FROM upload_aborts ORDER BY id')).map((row) => row.id),
    ).toEqual(['kept']);

    await env.DB.prepare(
      `INSERT INTO upload_aborts (id, key, r2_upload_id, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind('again', `videos/${videoId}/versions/ver/source/Again.mp4`, 'up-again', START)
      .run();
    expect(
      (await call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(200);
    expect(
      (await rows<{ id: string }>('SELECT id FROM upload_aborts ORDER BY id')).map((row) => row.id),
    ).toEqual(['kept']);
  });

  it('still clears a pending abort whose key safeFilename built from an address', async () => {
    const ctx = await setup();
    const { videoId } = await seedVideo(ctx);
    const filename = 'jane.doe@client.com.mp4';
    const key = versionSourceKey(videoId, 'ver', filename);
    const other = newId(START);
    expect(key).not.toContain('@');
    expect(key.endsWith(`/${safeFilename(filename)}`)).toBe(true);
    await env.DB.prepare(
      `INSERT INTO upload_aborts (id, key, r2_upload_id, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)`,
    )
      .bind(
        'sanitised',
        key,
        'up-safe',
        START,
        'kept',
        versionSourceKey(other, 'ver', filename),
        'up-kept',
        START,
      )
      .run();
    expect(
      (
        await call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, {
          cookie: ctx.admin.cookie,
          json: { confirm: 'Invoice matching' },
        })
      ).status,
    ).toBe(200);
    expect(
      (await rows<{ id: string }>('SELECT id FROM upload_aborts ORDER BY id')).map((row) => row.id),
    ).toEqual(['kept']);
  });

  it('leaves a tombstone, purges the children and storage, keeps the share item, and audits', async () => {
    const ctx = await setup();
    const { videoId, share } = await richVideo(ctx);
    const res = await call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, {
      cookie: ctx.admin.cookie,
      json: { confirm: 'Confidential demo' },
    });
    expect(res.status).toBe(200);

    expect(await one('SELECT * FROM videos')).toMatchObject({
      id: videoId,
      title: 'Deleted video',
      description: null,
      status: 'deleted',
      section: null,
      service_line_id: null,
      language: null,
      current_version_id: null,
      published_version_id: null,
      published_at: null,
    });
    for (const table of [
      'video_customers',
      'video_use_cases',
      'detections',
      'search_chunks',
      'video_analysis',
      'source_files',
      'video_versions',
    ]) {
      expect(await count(table), table).toBe(0);
    }
    // The screening still lists the item; it now points at a tombstone ("no longer available").
    expect(await rows('SELECT share_id, video_id FROM share_items')).toEqual([
      { share_id: share, video_id: videoId },
    ]);
    const left = (await env.BUCKET.list()).objects.map((o) => o.key);
    expect(left).toEqual([`videos/${videoId}x/keep.txt`]);
    // Only this video's vectors go (by chunk id); another video's stay.
    expect((await ctx.search.query([1, 0], 10)).map((h) => h.id)).toEqual(['other-video:s']);
    const [log] = await audits('video.delete');
    expect(log).toMatchObject({ target_id: videoId, actor_id: ctx.admin.user.id });
    expect(String(log!.metadata)).not.toContain('Confidential');

    const list = await json(
      await call(ctx.app, 'GET', '/api/admin/videos', { cookie: ctx.admin.cookie }),
    );
    expect(list.items).toEqual([]);
    expect(
      (await call(ctx.app, 'GET', `/api/admin/videos/${videoId}`, { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(404);
  });

  it('can be repeated on a tombstone to finish a cleanup that stopped midway, without a second audit row', async () => {
    const ctx = await setup();
    const { videoId, versionId } = await richVideo(ctx);
    const del = () =>
      call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, {
        cookie: ctx.admin.cookie,
        json: { confirm: 'Confidential demo' },
      });
    expect((await del()).status).toBe(200);
    await env.BUCKET.put(`videos/${videoId}/versions/${versionId}/leftover.bin`, 'x');
    expect(
      (await call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(200);
    expect((await env.BUCKET.list({ prefix: `videos/${videoId}/` })).objects).toEqual([]);
    expect(await audits('video.delete')).toHaveLength(1);
    expect(
      (
        await call(ctx.app, 'DELETE', `/api/admin/videos/${newId(START)}`, {
          cookie: ctx.admin.cookie,
        })
      ).status,
    ).toBe(404);
  });

  const remove = (ctx: Ctx, videoId: string) =>
    call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, {
      cookie: ctx.admin.cookie,
      json: { confirm: 'Confidential demo' },
    });

  it('tombstones the video before it removes vectors', async () => {
    const ctx = await setup();
    const { videoId } = await richVideo(ctx);
    const seen: string[] = [];
    const original = ctx.search.deleteByIds.bind(ctx.search);
    ctx.search.deleteByIds = async (ids) => {
      const row = await env.DB.prepare('SELECT status FROM videos WHERE id = ?')
        .bind(videoId)
        .first<{ status: string }>();
      seen.push(row?.status ?? 'missing');
      await original(ids);
    };
    expect((await remove(ctx, videoId)).status).toBe(200);
    expect(seen).toEqual(['deleted']);
  });

  it('retries vector cleanup after a tombstone when the index rejects the first delete', async () => {
    const ctx = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { videoId, versionId } = await richVideo(ctx);
    const original = ctx.search.deleteByIds.bind(ctx.search);
    ctx.search.deleteByIds = () => Promise.reject(new Error('vectorize down'));
    const failed = await remove(ctx, videoId);
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(await one('SELECT status FROM videos WHERE id = ?', videoId)).toEqual({
      status: 'deleted',
    });
    // Chunk rows are purged with the tombstone. The vectors stay until a retry, which has to
    // know the ids from the delete that already committed.
    expect((await ctx.search.query([1, 0], 10)).map((hit) => hit.id)).toContain(`${versionId}:s`);
    ctx.search.deleteByIds = original;
    const retry = await call(ctx.app, 'DELETE', `/api/admin/videos/${videoId}`, {
      cookie: ctx.admin.cookie,
    });
    expect(retry.status).toBe(200);
    expect((await ctx.search.query([1, 0], 10)).map((hit) => hit.id)).toEqual(['other-video:s']);
  });
});

// ------------------------------------------------------------------ reprocess

describe('reprocessing a failed version', () => {
  const path = (videoId: string, versionId: string) =>
    `/api/admin/videos/${videoId}/versions/${versionId}/reprocess`;

  it('restarts only a failed version: processing, error cleared, workflow started and its id stored', async () => {
    const ctx = await setup();
    const { videoId, versionId } = await seedVideo(ctx, { versionStatus: 'failed' });
    await env.DB.prepare(
      `UPDATE video_versions SET error = 'Processing failed in step analyze', workflow_id = 'old' WHERE id = ?`,
    )
      .bind(versionId)
      .run();

    const res = await call(ctx.app, 'POST', path(videoId, versionId), { cookie: ctx.admin.cookie });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { workflowId: string };
    expect(body.workflowId).toMatch(new RegExp(`^${versionId}-[0-9A-HJKMNP-TV-Z]{26}$`));
    expect(ctx.workflow.started).toEqual([versionId]);
    expect(await one('SELECT status, error, workflow_id FROM video_versions')).toEqual({
      status: 'processing',
      error: null,
      workflow_id: body.workflowId,
    });
    expect(await audits('version.reprocess')).toHaveLength(1);

    // A second click (or a stale page) cannot start another run.
    expect(
      (await call(ctx.app, 'POST', path(videoId, versionId), { cookie: ctx.admin.cookie })).status,
    ).toBe(409);
    expect(ctx.workflow.started).toHaveLength(1);
  });

  it.each(['needs_review', 'ready', 'processing'] as const)(
    'refuses a %s version without touching it',
    async (versionStatus) => {
      const ctx = await setup();
      const { videoId, versionId } = await seedVideo(ctx, { versionStatus });
      const res = await call(ctx.app, 'POST', path(videoId, versionId), {
        cookie: ctx.admin.cookie,
      });
      expect(res.status).toBe(409);
      expect(ctx.workflow.started).toEqual([]);
      expect(await one('SELECT status FROM video_versions')).toEqual({ status: versionStatus });
      expect(await audits('version.reprocess')).toHaveLength(0);
    },
  );

  it('404s a version of another video, and marks it failed again when the workflow cannot start', async () => {
    const failing: Workflow = {
      async start() {
        throw new Error('workflow down');
      },
    };
    const ctx = await setup({ workflow: failing });
    const a = await seedVideo(ctx, { versionStatus: 'failed' });
    const b = await seedVideo(ctx, { versionStatus: 'failed' });
    expect(
      (await call(ctx.app, 'POST', path(a.videoId, b.versionId), { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(404);

    const res = await call(ctx.app, 'POST', path(a.videoId, a.versionId), {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(500);
    expect(await one('SELECT status, error FROM video_versions WHERE id = ?', a.versionId)).toEqual(
      {
        status: 'failed',
        error: 'Processing could not be started',
      },
    );
  });

  it('keeps the version failed and does not start the workflow when the workflow id cannot be stored', async () => {
    const ctx = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { videoId, versionId } = await seedVideo(ctx, { versionStatus: 'failed' });
    await env.DB.prepare('DROP TRIGGER IF EXISTS broken_workflow_id').run();
    await env.DB.prepare(
      `CREATE TRIGGER broken_workflow_id BEFORE UPDATE ON video_versions
       WHEN NEW.workflow_id IS NOT NULL AND IFNULL(OLD.workflow_id, '') <> NEW.workflow_id
       BEGIN SELECT RAISE(ABORT, 'workflow id'); END`,
    ).run();
    try {
      const res = await call(ctx.app, 'POST', path(videoId, versionId), {
        cookie: ctx.admin.cookie,
      });
      expect(res.status).toBe(500);
    } finally {
      await env.DB.prepare('DROP TRIGGER IF EXISTS broken_workflow_id').run();
    }
    expect(
      await one('SELECT status, error, workflow_id FROM video_versions WHERE id = ?', versionId),
    ).toEqual({
      status: 'failed',
      error: null,
      workflow_id: null,
    });
    expect(ctx.workflow.started).toEqual([]);
    const again = await call(ctx.app, 'POST', path(videoId, versionId), {
      cookie: ctx.admin.cookie,
    });
    expect(again.status).toBe(202);
    const body = (await again.json()) as { workflowId: string };
    expect(body.workflowId).toMatch(new RegExp(`^${versionId}-[0-9A-HJKMNP-TV-Z]{26}$`));
    expect(ctx.workflow.started).toEqual([versionId]);
    expect(
      await one('SELECT status, workflow_id FROM video_versions WHERE id = ?', versionId),
    ).toEqual({
      status: 'processing',
      workflow_id: body.workflowId,
    });
  });
});

// ------------------------------------------------------------------ users

describe('users', () => {
  const patch = (ctx: Ctx, id: string, json: unknown, cookie = ctx.admin.cookie) =>
    call(ctx.app, 'PATCH', `/api/admin/users/${id}`, { cookie, json });

  it('lists users with pagination', async () => {
    const ctx = await setup();
    await env.DB.prepare('UPDATE users SET created_at = ? WHERE id = ?')
      .bind(START + 1, ctx.member.user.id)
      .run();
    await env.DB.prepare('UPDATE users SET created_at = ? WHERE id = ?')
      .bind(START, ctx.admin.user.id)
      .run();
    const p1 = await json(
      await call(ctx.app, 'GET', '/api/admin/users?limit=1', { cookie: ctx.admin.cookie }),
    );
    expect(p1.items).toMatchObject([{ id: ctx.admin.user.id, role: 'admin' }]);
    const p2 = await json(
      await call(ctx.app, 'GET', `/api/admin/users?limit=1&cursor=${p1.nextCursor}`, {
        cookie: ctx.admin.cookie,
      }),
    );
    expect(p2.items).toMatchObject([{ id: ctx.member.user.id, role: 'member' }]);
    expect(p2.nextCursor).toBeNull();
  });

  it('cannot demote or disable the last active admin (409), however it is asked', async () => {
    const ctx = await setup();
    expect((await patch(ctx, ctx.admin.user.id, { role: 'member' })).status).toBe(409);
    expect((await patch(ctx, ctx.admin.user.id, { disabled: true })).status).toBe(409);
    expect((await patch(ctx, ctx.admin.user.id, { role: 'member', disabled: true })).status).toBe(
      409,
    );
    expect(
      await one('SELECT role, disabled_at FROM users WHERE id = ?', ctx.admin.user.id),
    ).toEqual({ role: 'admin', disabled_at: null });
    expect(await audits('user.role_change')).toHaveLength(0);
  });

  it('a disabled admin does not count as another admin', async () => {
    const ctx = await setup();
    const second = await signedIn(ctx.deps, 'admin');
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(START, second.user.id)
      .run();
    expect((await patch(ctx, ctx.admin.user.id, { role: 'member' })).status).toBe(409);
  });

  it('demotes an admin when another active admin exists; audited with from/to', async () => {
    const ctx = await setup();
    const second = await signedIn(ctx.deps, 'admin');
    const res = await patch(ctx, second.user.id, { role: 'member' });
    expect(res.status).toBe(200);
    expect((await json(res)).user).toMatchObject({ id: second.user.id, role: 'member' });
    const [log] = await audits('user.role_change');
    expect(JSON.parse(log!.metadata as string)).toEqual({ from: 'admin', to: 'member' });
    // ...and the one admin left cannot be demoted.
    expect((await patch(ctx, ctx.admin.user.id, { role: 'member' })).status).toBe(409);
  });

  it('promotes a member; a no-op change writes no audit row', async () => {
    const ctx = await setup();
    expect((await patch(ctx, ctx.member.user.id, { role: 'admin' })).status).toBe(200);
    expect(await audits('user.role_change')).toHaveLength(1);
    expect((await patch(ctx, ctx.member.user.id, { role: 'admin' })).status).toBe(200);
    expect(await audits('user.role_change')).toHaveLength(1);
  });

  it('cannot disable yourself, even with another admin around', async () => {
    const ctx = await setup();
    await signedIn(ctx.deps, 'admin');
    expect((await patch(ctx, ctx.admin.user.id, { disabled: true })).status).toBe(409);
  });

  it("disabling deletes the user's sessions and locks them out; enabling lets them back", async () => {
    const ctx = await setup();
    const colleague = await signedIn(ctx.deps, 'member');
    const me = () => call(ctx.app, 'GET', '/api/admin/settings', { cookie: colleague.cookie });
    expect((await me()).status).toBe(403); // signed in, just not an admin

    expect(await count('sessions')).toBe(3);
    const res = await patch(ctx, colleague.user.id, { disabled: true });
    expect(res.status).toBe(200);
    expect(await rows('SELECT id_hash FROM sessions WHERE user_id = ?', colleague.user.id)).toEqual(
      [],
    );
    expect(await count('sessions')).toBe(2);
    expect((await me()).status).toBe(401);
    expect(await audits('user.disable')).toHaveLength(1);

    expect((await patch(ctx, colleague.user.id, { disabled: false })).status).toBe(200);
    expect(await one('SELECT disabled_at FROM users WHERE id = ?', colleague.user.id)).toEqual({
      disabled_at: null,
    });
    expect(await audits('user.enable')).toHaveLength(1);
  });

  it("disabling revokes the user's live screenings, one share.revoke audit row each, and leaves others alone", async () => {
    const ctx = await setup();
    const colleague = await signedIn(ctx.deps, 'member');
    const insert = (id: string, by: string, revokedAt: number | null) =>
      env.DB.prepare(
        'INSERT INTO shares (id, token_hash, created_by, created_at, revoked_at) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(id, `h-${id}`, by, START, revokedAt)
        .run();
    const live = newId(START);
    const liveToo = newId(START);
    const already = newId(START);
    const mine = newId(START);
    await insert(live, colleague.user.id, null);
    await insert(liveToo, colleague.user.id, null);
    await insert(already, colleague.user.id, START - 5);
    await insert(mine, ctx.member.user.id, null);

    expect((await patch(ctx, colleague.user.id, { disabled: true })).status).toBe(200);
    const state = async (id: string) =>
      (await one<{ revoked_at: number | null }>('SELECT revoked_at FROM shares WHERE id = ?', id))
        ?.revoked_at;
    expect(await state(live)).toBe(START);
    expect(await state(liveToo)).toBe(START);
    expect(await state(already)).toBe(START - 5);
    expect(await state(mine)).toBeNull();

    const log = await audits('share.revoke');
    expect(log.map((r) => r.target_id).sort()).toEqual([live, liveToo].sort());
    expect(log[0]).toMatchObject({ actor_id: ctx.admin.user.id, target_type: 'share' });
    expect(JSON.parse(log[0]!.metadata as string)).toEqual({ reason: 'creator_disabled' });

    // Enabling again does not bring them back.
    expect((await patch(ctx, colleague.user.id, { disabled: false })).status).toBe(200);
    expect(await state(live)).toBe(START);
  });

  it('a refused disable (last admin) revokes nothing', async () => {
    const ctx = await setup();
    const id = newId(START);
    await env.DB.prepare(
      'INSERT INTO shares (id, token_hash, created_by, created_at) VALUES (?, ?, ?, ?)',
    )
      .bind(id, `h-${id}`, ctx.admin.user.id, START)
      .run();
    expect((await patch(ctx, ctx.admin.user.id, { disabled: true })).status).toBe(409);
    expect((await one('SELECT revoked_at FROM shares WHERE id = ?', id))?.revoked_at).toBeNull();
    expect(await audits('share.revoke')).toHaveLength(0);
  });

  it('validates the body and the user id', async () => {
    const ctx = await setup();
    expect((await patch(ctx, ctx.member.user.id, {})).status).toBe(400);
    expect((await patch(ctx, ctx.member.user.id, { role: 'owner' })).status).toBe(400);
    expect((await patch(ctx, newId(START), { role: 'admin' })).status).toBe(404);
  });
});

// ------------------------------------------------------------------ settings

describe('settings', () => {
  it('defaults to 24 months, stores a new value, and reports the AI provider read-only', async () => {
    const ctx = await setup();
    const get = async () =>
      json(await call(ctx.app, 'GET', '/api/admin/settings', { cookie: ctx.admin.cookie }));
    expect(await get()).toEqual({
      retentionMonths: 24,
      rightsGate: 'off',
      aiProvider: 'fake',
    });

    const put = await call(ctx.app, 'PUT', '/api/admin/settings', {
      cookie: ctx.admin.cookie,
      json: { retentionMonths: 36 },
    });
    expect(put.status).toBe(200);
    expect(await json(put)).toMatchObject({ retentionMonths: 36 });
    expect(await get()).toMatchObject({ retentionMonths: 36 });
    expect(await rows('SELECT key, value FROM settings')).toEqual([
      { key: 'retentionMonths', value: '36' },
    ]);
    const [log] = await audits('settings.update');
    expect(JSON.parse(log!.metadata as string)).toEqual({ from: 24, to: 36 });
  });

  it.each([0, 61, 1.5, '12', null])('rejects retentionMonths %s', async (value) => {
    const ctx = await setup();
    const res = await call(ctx.app, 'PUT', '/api/admin/settings', {
      cookie: ctx.admin.cookie,
      json: { retentionMonths: value },
    });
    expect(res.status).toBe(400);
    expect(await count('settings')).toBe(0);
    expect(await audits('settings.update')).toHaveLength(0);
  });

  it('accepts the bounds 1 and 60 and ignores a provider sent in the body', async () => {
    const ctx = await setup();
    for (const months of [1, 60]) {
      const res = await call(ctx.app, 'PUT', '/api/admin/settings', {
        cookie: ctx.admin.cookie,
        json: { retentionMonths: months, aiProvider: 'fake' },
      });
      expect((await json(res)).retentionMonths).toBe(months);
    }
  });

  it('reports Workers AI without a demo flag', async () => {
    const ctx = await setup({ config: testConfig({ AI_PROVIDER: 'workers-ai' }) });
    const res = await json(
      await call(ctx.app, 'GET', '/api/admin/settings', { cookie: ctx.admin.cookie }),
    );
    expect(res).toMatchObject({ aiProvider: 'workers-ai' });
    expect(res).not.toHaveProperty('demoAiBanner');
  });

  it('falls back to the default when the stored value is out of range', async () => {
    const ctx = await setup();
    await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('retentionMonths', '999')`,
    ).run();
    const res = await json(
      await call(ctx.app, 'GET', '/api/admin/settings', { cookie: ctx.admin.cookie }),
    );
    expect(res.retentionMonths).toBe(24);
  });
});

// ------------------------------------------------------------------ taxonomy

describe('taxonomy', () => {
  const base = '/api/admin/taxonomy';

  it('creates terms with a slug from the name, unique per kind, and lists them', async () => {
    const ctx = await setup();
    const create = (kind: string, name: string, extra = {}) =>
      call(ctx.app, 'POST', `${base}/${kind}`, {
        cookie: ctx.admin.cookie,
        json: { name, ...extra },
      });

    const a = await create('offer', 'Éco Système & Co');
    expect(a.status).toBe(201);
    expect((await json(a)).term).toMatchObject({
      kind: 'offer',
      name: 'Éco Système & Co',
      slug: 'eco-systeme-and-co',
      active: true,
    });
    // Same slug, same kind: conflict. Same name in another kind: fine.
    expect((await create('offer', 'eco systeme and co')).status).toBe(409);
    expect((await create('use_case', 'Éco Système & Co')).status).toBe(201);
    expect((await create('offer', '日本語')).status).toBe(400);
    expect((await create('offer', '')).status).toBe(400);
    expect((await create('team', 'x')).status).toBe(404);

    const second = await create('offer', 'Zeta', { position: 0 });
    const list = await json(
      await call(ctx.app, 'GET', `${base}/offer`, { cookie: ctx.admin.cookie }),
    );
    expect(list.items.map((t: { name: string }) => t.name)).toEqual(['Zeta', 'Éco Système & Co']);
    expect((await json(second)).term.position).toBe(0);
    expect(await audits('taxonomy.create')).toHaveLength(3);
    expect(String((await audits('taxonomy.create'))[0]!.target_id)).toMatch(/^[0-9A-Z]{26}$/);
  });

  it('appends new terms after the last position', async () => {
    const ctx = await setup();
    const make = async (name: string) =>
      (
        await json(
          await call(ctx.app, 'POST', `${base}/offer`, {
            cookie: ctx.admin.cookie,
            json: { name },
          }),
        )
      ).term;
    const x = await make('First');
    const y = await make('Second');
    expect(y.position).toBe(x.position + 1);
  });

  it('renames (re-slugging), reorders and deactivates; a clashing rename is 409', async () => {
    const ctx = await setup();
    const make = async (name: string) =>
      (
        await json(
          await call(ctx.app, 'POST', `${base}/offer`, {
            cookie: ctx.admin.cookie,
            json: { name },
          }),
        )
      ).term;
    const a = await make('Alpha');
    const b = await make('Beta');
    const patch = (id: string, json: unknown, kind = 'offer') =>
      call(ctx.app, 'PATCH', `${base}/${kind}/${id}`, { cookie: ctx.admin.cookie, json });

    const renamed = await patch(a.id, { name: 'Gamma Ray', position: 9, active: false });
    expect((await json(renamed)).term).toMatchObject({
      name: 'Gamma Ray',
      slug: 'gamma-ray',
      position: 9,
      active: false,
    });
    expect((await patch(b.id, { name: 'gamma ray' })).status).toBe(409);
    expect((await patch(b.id, {})).status).toBe(400);
    expect((await patch(a.id, { active: true }, 'use_case')).status).toBe(404); // wrong kind
    expect(await audits('taxonomy.update')).toHaveLength(1);
  });

  it('deletes an unused term, but deactivates one that videos use', async () => {
    const ctx = await setup();
    const make = async (kind: string, name: string) =>
      (
        await json(
          await call(ctx.app, 'POST', `${base}/${kind}`, {
            cookie: ctx.admin.cookie,
            json: { name },
          }),
        )
      ).term;
    const del = (kind: string, id: string) =>
      call(ctx.app, 'DELETE', `${base}/${kind}/${id}`, { cookie: ctx.admin.cookie });
    const { videoId } = await seedVideo(ctx);

    const unused = await make('offer', 'Unused');
    const res = await json(await del('offer', unused.id));
    expect(res).toEqual({ id: unused.id, deactivated: false });
    expect(await rows('SELECT id FROM taxonomy_terms WHERE id = ?', unused.id)).toEqual([]);
    expect(await audits('taxonomy.delete')).toHaveLength(1);

    const asOffer = await make('offer', 'Used offer');
    const asUseCase = await make('use_case', 'Used use case');
    await env.DB.prepare('UPDATE videos SET offer_id = ? WHERE id = ?')
      .bind(asOffer.id, videoId)
      .run();
    await env.DB.prepare('INSERT INTO video_use_cases (video_id, term_id) VALUES (?, ?)')
      .bind(videoId, asUseCase.id)
      .run();
    expect(await json(await del('offer', asOffer.id))).toEqual({
      id: asOffer.id,
      deactivated: true,
    });
    expect(await json(await del('use_case', asUseCase.id))).toEqual({
      id: asUseCase.id,
      deactivated: true,
    });
    expect(
      await rows('SELECT active FROM taxonomy_terms WHERE id IN (?, ?)', asOffer.id, asUseCase.id),
    ).toEqual([{ active: 0 }, { active: 0 }]);
    expect(await audits('taxonomy.deactivate')).toHaveLength(2);
    expect((await del('offer', newId(START))).status).toBe(404);
  });

  it('reorders terms in one request with the same authz and one audit per change', async () => {
    const ctx = await setup();
    const make = async (name: string) =>
      (
        await json(
          await call(ctx.app, 'POST', `${base}/offer`, {
            cookie: ctx.admin.cookie,
            json: { name },
          }),
        )
      ).term as { id: string; name: string; position: number };
    const alpha = await make('Alpha');
    const beta = await make('Beta');
    const gamma = await make('Gamma');
    const names = async () =>
      (
        (await json(await call(ctx.app, 'GET', `${base}/offer`, { cookie: ctx.admin.cookie })))
          .items as { name: string }[]
      ).map((term) => term.name);

    const reorder = (cookie: string, items: { id: string; position: number }[], kind = 'offer') =>
      call(ctx.app, 'POST', `${base}/${kind}/reorder`, { cookie, json: { items } });

    expect((await reorder(ctx.member.cookie, [{ id: gamma.id, position: 0 }])).status).toBe(403);
    expect(await audits('taxonomy.update')).toHaveLength(0);
    expect(await names()).toEqual(['Alpha', 'Beta', 'Gamma']);

    const missing = await reorder(ctx.admin.cookie, [
      { id: gamma.id, position: 0 },
      { id: newId(START), position: 1 },
    ]);
    expect(missing.status).toBe(404);
    expect(await names()).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(await audits('taxonomy.update')).toHaveLength(0);

    const wrongKind = await reorder(
      ctx.admin.cookie,
      [
        { id: gamma.id, position: 0 },
        { id: alpha.id, position: 1 },
      ],
      'use_case',
    );
    expect(wrongKind.status).toBe(404);
    expect(await names()).toEqual(['Alpha', 'Beta', 'Gamma']);

    const res = await reorder(ctx.admin.cookie, [
      { id: gamma.id, position: 0 },
      { id: alpha.id, position: 1 },
      { id: beta.id, position: 2 },
    ]);
    expect(res.status).toBe(200);
    expect(await names()).toEqual(['Gamma', 'Alpha', 'Beta']);
    const auditRows = await audits('taxonomy.update');
    expect(auditRows).toHaveLength(3);
    expect(auditRows.map((row) => String(row.target_id)).sort()).toEqual(
      [alpha.id, beta.id, gamma.id].sort(),
    );
    for (const row of auditRows) {
      expect(row.target_type).toBe('taxonomy_term');
      expect(String(row.actor_id)).toBe(ctx.admin.user.id);
      expect(JSON.parse(String(row.metadata))).toEqual({ kind: 'offer', fields: ['position'] });
    }
    expect((await reorder(ctx.admin.cookie, [])).status).toBe(400);
  });
});

// ------------------------------------------------------------------ customers, ignored orgs, domains

describe('customers', () => {
  const cust = '/api/admin/customers';

  it('creates, lists with usage, edits and deletes; aliases are capped at 20 of at most 120 characters', async () => {
    const ctx = await setup();
    const create = (json: unknown) =>
      call(ctx.app, 'POST', cust, { cookie: ctx.admin.cookie, json });

    const res = await create({ name: ' ACME Logistics ', aliases: ['ACME', 'acme', 'Acme Log'] });
    expect(res.status).toBe(201);
    const customer = (await json(res)).customer;
    expect(customer).toMatchObject({
      name: 'ACME Logistics',
      aliases: ['ACME', 'Acme Log'],
      createdBy: ctx.admin.user.id,
    });

    expect(
      (await create({ name: 'x', aliases: Array.from({ length: 20 }, (_, i) => `a${i}`) })).status,
    ).toBe(201);
    expect(
      (await create({ name: 'y', aliases: Array.from({ length: 21 }, (_, i) => `a${i}`) })).status,
    ).toBe(400);
    expect((await create({ name: 'z', aliases: ['a'.repeat(121)] })).status).toBe(400);
    expect((await create({ name: 'a'.repeat(121) })).status).toBe(400);
    expect((await create({ name: 'acme logistics GmbH' })).status).toBe(409);
    expect((await create({ name: 'Other', aliases: [] })).status).toBe(201);

    const list = await json(await call(ctx.app, 'GET', cust, { cookie: ctx.admin.cookie }));
    expect(list.items.map((c: { name: string }) => c.name)).toEqual([
      'ACME Logistics',
      'Other',
      'x',
    ]);
    expect(list.items[0].videoCount).toBe(0);

    const patched = await call(ctx.app, 'PATCH', `${cust}/${customer.id}`, {
      cookie: ctx.admin.cookie,
      json: { name: 'ACME Group Logistics', aliases: ['ACME'] },
    });
    expect((await json(patched)).customer).toMatchObject({
      name: 'ACME Group Logistics',
      aliases: ['ACME'],
    });
    expect(
      (
        await call(ctx.app, 'PATCH', `${cust}/${customer.id}`, {
          cookie: ctx.admin.cookie,
          json: { name: 'other' },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call(ctx.app, 'PATCH', `${cust}/${customer.id}`, {
          cookie: ctx.admin.cookie,
          json: {},
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(ctx.app, 'PATCH', `${cust}/${newId(START)}`, {
          cookie: ctx.admin.cookie,
          json: { name: 'q' },
        })
      ).status,
    ).toBe(404);
    // Renaming to its own name is allowed.
    expect(
      (
        await call(ctx.app, 'PATCH', `${cust}/${customer.id}`, {
          cookie: ctx.admin.cookie,
          json: { name: 'ACME Group Logistics' },
        })
      ).status,
    ).toBe(200);

    const del = await call(ctx.app, 'DELETE', `${cust}/${customer.id}`, {
      cookie: ctx.admin.cookie,
    });
    expect(del.status).toBe(204);
    expect(await audits('customer.create')).toHaveLength(3);
    expect(await audits('customer.update')).toHaveLength(2);
    expect(await audits('customer.delete')).toHaveLength(1);
  });

  it('refuses to delete a customer a video or detection still uses', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const used = await seedCustomer('Used by video');
    const { videoId } = await seedVideo(ctx, { detections: [{ matchedCustomerId: acme }] });
    await env.DB.prepare('INSERT INTO video_customers (video_id, customer_id) VALUES (?, ?)')
      .bind(videoId, used)
      .run();
    for (const id of [acme, used]) {
      expect(
        (await call(ctx.app, 'DELETE', `${cust}/${id}`, { cookie: ctx.admin.cookie })).status,
      ).toBe(409);
    }
    expect(await count('customers')).toBe(2);
    const list = await json(await call(ctx.app, 'GET', cust, { cookie: ctx.admin.cookie }));
    expect(list.items.find((c: { id: string }) => c.id === used).videoCount).toBe(1);
  });
});

describe('a customer or alias added after videos were processed', () => {
  const post = (ctx: Ctx, json: unknown) =>
    call(ctx.app, 'POST', '/api/admin/customers', { cookie: ctx.admin.cookie, json });

  async function chunk(videoId: string, versionId: string, kind: string, text: string, ms: number) {
    await env.DB.prepare(
      'INSERT INTO search_chunks (id, video_id, version_id, kind, start_ms, end_ms, text) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(newId(START), videoId, versionId, kind, ms, ms + 1000, text)
      .run();
  }
  const published = (ctx: Ctx, section: 'anonymised' | 'customers' = 'anonymised') =>
    seedVideo(ctx, { videoStatus: 'published', section, published: true, versionStatus: 'ready' });

  async function liveShare(ctx: Ctx, videoId: string) {
    const id = newId(START);
    await env.DB.prepare(
      'INSERT INTO shares (id, token_hash, created_by, created_at) VALUES (?, ?, ?, ?)',
    )
      .bind(id, `h-${id}`, ctx.member.user.id, START)
      .run();
    await env.DB.prepare('INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, 0)')
      .bind(id, videoId)
      .run();
    return id;
  }
  const namesCustomer = (userId: string) =>
    rows<{ video_id: string }>(
      "SELECT json_extract(payload, '$.videoId') AS video_id FROM notifications WHERE kind = 'video_names_customer' AND user_id = ? ORDER BY 1",
      userId,
    );

  it('flags published Anonymised videos whose stored transcript or OCR mentions it, and nothing else', async () => {
    const ctx = await setup();
    const hit = await published(ctx);
    await chunk(hit.videoId, hit.versionId, 'transcript', 'now the Globex dashboard loads', 61_000);
    const ocrHit = await published(ctx);
    await chunk(ocrHit.videoId, ocrHit.versionId, 'ocr', 'GLOBEX quarterly numbers', 4_000);
    const clean = await published(ctx);
    await chunk(clean.videoId, clean.versionId, 'transcript', 'generic walkthrough', 0);
    const summaryOnly = await published(ctx);
    await chunk(summaryOnly.videoId, summaryOnly.versionId, 'summary', 'A demo for Globex', 0);
    const named = await published(ctx, 'customers');
    await chunk(named.videoId, named.versionId, 'transcript', 'Globex again', 0);
    const shareId = await liveShare(ctx, hit.videoId);
    const cleanShare = await liveShare(ctx, clean.videoId);

    const res = await post(ctx, { name: 'Globex' });
    expect(res.status).toBe(201);
    const customerId = (await json(res)).customer.id as string;

    // Admins are told which videos; the member (not an admin) is not.
    expect((await namesCustomer(ctx.admin.user.id)).map((n) => n.video_id).sort()).toEqual(
      [hit.videoId, ocrHit.videoId].sort(),
    );
    expect(await namesCustomer(ctx.member.user.id)).toEqual([]);

    // The live screening of a flagged video is flagged; its creator and the admins are told. Others are not.
    expect(
      (await one<{ flagged_at: number }>('SELECT flagged_at FROM shares WHERE id = ?', shareId))
        ?.flagged_at,
    ).toBe(START);
    expect(
      (
        await one<{ flagged_at: number | null }>(
          'SELECT flagged_at FROM shares WHERE id = ?',
          cleanShare,
        )
      )?.flagged_at,
    ).toBeNull();
    const flagged = await rows<{ user_id: string }>(
      "SELECT user_id FROM notifications WHERE kind = 'share_flagged' AND json_extract(payload, '$.shareId') = ?",
      shareId,
    );
    expect(flagged.map((n) => n.user_id).sort()).toEqual(
      [ctx.member.user.id, ctx.admin.user.id].sort(),
    );

    // The published version is untouched (immutable) and the video stays online until an admin acts.
    for (const v of [hit, ocrHit]) {
      expect(
        (
          await one<{ status: string }>(
            'SELECT status FROM video_versions WHERE id = ?',
            v.versionId,
          )
        )?.status,
      ).toBe('ready');
      expect(
        (await one<{ status: string }>('SELECT status FROM videos WHERE id = ?', v.videoId))
          ?.status,
      ).toBe('published');
    }
    expect(await rows('SELECT 1 FROM detections')).toHaveLength(0);

    const log = await audits('video.customer_flag');
    expect(log.map((r) => r.target_id).sort()).toEqual([hit.videoId, ocrHit.videoId].sort());
    expect(JSON.parse(log[0]!.metadata as string)).toEqual({ customerId });
  });

  it('flags on a new alias or a rename, not on a change that adds no new name, and never twice', async () => {
    const ctx = await setup();
    const id = await seedCustomer('Acme', []);
    const v = await published(ctx);
    await chunk(v.videoId, v.versionId, 'transcript', 'we built this for initech last year', 0);
    const patch = (json: unknown) =>
      call(ctx.app, 'PATCH', `/api/admin/customers/${id}`, { cookie: ctx.admin.cookie, json });

    expect((await patch({ name: 'Acme' })).status).toBe(200);
    expect(await namesCustomer(ctx.admin.user.id)).toHaveLength(0);

    expect((await patch({ aliases: ['Initech'] })).status).toBe(200);
    expect(await namesCustomer(ctx.admin.user.id)).toHaveLength(1);
    expect((await patch({ aliases: ['Initech', 'Initech Inc'] })).status).toBe(200);
    expect(await namesCustomer(ctx.admin.user.id)).toHaveLength(1);
    expect(await audits('video.customer_flag')).toHaveLength(1);
  });

  it('ignores archived videos', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, {
      videoStatus: 'archived',
      section: 'anonymised',
      published: true,
      versionStatus: 'ready',
    });
    await chunk(v.videoId, v.versionId, 'transcript', 'Globex again', 0);
    expect((await post(ctx, { name: 'Globex' })).status).toBe(201);
    expect(await namesCustomer(ctx.admin.user.id)).toHaveLength(0);
  });
});

describe('ignored organisations', () => {
  const path = '/api/admin/ignored-orgs';

  it('adds by normalised name (once), lists and removes; known customers cannot be ignored', async () => {
    const ctx = await setup();
    await seedCustomer('ACME Logistics', ['ACME']);
    const create = (json: unknown) =>
      call(ctx.app, 'POST', path, { cookie: ctx.admin.cookie, json });

    const res = await create({ name: 'Microsoft Azure Ltd', reason: 'Cloud vendor' });
    expect(res.status).toBe(201);
    const org = (await json(res)).ignoredOrg;
    expect(org).toMatchObject({
      name: 'Microsoft Azure Ltd',
      normalized: 'microsoft azure',
      reason: 'Cloud vendor',
    });
    expect((await create({ name: 'MICROSOFT AZURE' })).status).toBe(409);
    expect((await create({ name: 'Acme' })).status).toBe(409);
    expect((await create({ name: '   ' })).status).toBe(400);
    expect((await create({ name: '***' })).status).toBe(400);

    const list = await json(await call(ctx.app, 'GET', path, { cookie: ctx.admin.cookie }));
    expect(list.items).toHaveLength(1);
    expect(
      (await call(ctx.app, 'DELETE', `${path}/${org.id}`, { cookie: ctx.admin.cookie })).status,
    ).toBe(204);
    expect(
      (await call(ctx.app, 'DELETE', `${path}/${org.id}`, { cookie: ctx.admin.cookie })).status,
    ).toBe(404);
    expect(await audits('ignored_org.create')).toHaveLength(1);
    expect(await audits('ignored_org.delete')).toHaveLength(1);
  });
});

describe('allowed domains', () => {
  const path = '/api/admin/allowed-domains';

  it('lists, adds (normalised), rejects bad or duplicate domains, removes, and protects your own domain', async () => {
    const ctx = await setup();
    const add = (domain: string) =>
      call(ctx.app, 'POST', path, { cookie: ctx.admin.cookie, json: { domain } });

    const list = await json(await call(ctx.app, 'GET', path, { cookie: ctx.admin.cookie }));
    expect(list.items.map((d: { domain: string }) => d.domain)).toEqual([
      'amaris.com',
      'mantu.com',
    ]);

    expect((await add(' Partner.EXAMPLE.org ')).status).toBe(201);
    expect(
      await rows(
        "SELECT domain, created_by FROM allowed_domains WHERE domain = 'partner.example.org'",
      ),
    ).toEqual([{ domain: 'partner.example.org', created_by: ctx.admin.user.id }]);
    expect((await add('partner.example.org')).status).toBe(409);
    for (const bad of ['nodot', '-a.com', 'a b.com', 'x@y.com', '']) {
      expect((await add(bad)).status, bad).toBe(400);
    }

    expect(
      (await call(ctx.app, 'DELETE', `${path}/partner.example.org`, { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(204);
    expect(
      (await call(ctx.app, 'DELETE', `${path}/partner.example.org`, { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(404);
    // The admin is @mantu.com: removing it would lock them (and colleagues) out.
    expect(
      (await call(ctx.app, 'DELETE', `${path}/mantu.com`, { cookie: ctx.admin.cookie })).status,
    ).toBe(409);
    expect(
      (await call(ctx.app, 'DELETE', `${path}/amaris.com`, { cookie: ctx.admin.cookie })).status,
    ).toBe(204);
    expect(await audits('allowed_domain.create')).toHaveLength(1);
    expect(await audits('allowed_domain.delete')).toHaveLength(2);
  });
});

// ------------------------------------------------------------------ audit log

describe('audit log', () => {
  it('lists newest first with a cursor and filters; members cannot read it', async () => {
    const ctx = await setup();
    const times = [START, START + 1, START + 2];
    for (const [i, at] of times.entries()) {
      await db.insert(schema.auditLog).values({
        id: newId(at),
        actorType: 'user',
        actorId: ctx.admin.user.id,
        action: i === 1 ? 'video.archive' : 'video.update',
        targetType: 'video',
        targetId: `t${i}`,
        createdAt: at,
      });
    }
    const get = (qs: string, cookie = ctx.admin.cookie) =>
      call(ctx.app, 'GET', `/api/admin/audit${qs}`, { cookie });
    const p1 = await json(await get('?limit=2'));
    expect(p1.items.map((r: { targetId: string }) => r.targetId)).toEqual(['t2', 't1']);
    const p2 = await json(await get(`?limit=2&cursor=${p1.nextCursor}`));
    expect(p2.items.map((r: { targetId: string }) => r.targetId)).toEqual(['t0']);
    expect(p2.nextCursor).toBeNull();
    const filtered = await json(await get('?action=video.archive'));
    expect(filtered.items.map((r: { targetId: string }) => r.targetId)).toEqual(['t1']);
    expect((await json(await get('?targetId=t0'))).items).toHaveLength(1);
    expect((await get('', ctx.member.cookie)).status).toBe(403);
    expect((await get('?cursor=bad')).status).toBe(400);
  });
});

// ------------------------------------------------------------------ fix round 1

describe('resolving after a publish (stale read)', () => {
  async function stale(ctx: Ctx) {
    const acme = await seedCustomer('ACME', ['ACME']);
    const v = await seedVideo(ctx, { detections: [{ text: 'Globex', status: 'dismissed' }] });
    // The second admin's route read the detection while it was resolvable...
    const detection = (await detectionsRepo.findById(db, v.detectionIds[0]!))!;
    // ...then an Anonymised publish committed.
    const res = await publish(ctx, v.videoId, { section: 'anonymised', noCustomerConfirmed: true });
    expect(res.status).toBe(200);
    return { acme, detection, ...v };
  }
  const by = { userId: 'u', at: START };
  const audit = { actorType: 'user' as const, action: 'detection.confirm' as const, at: START };

  it('confirm of an existing customer is refused and writes nothing', async () => {
    const ctx = await setup();
    const { acme, detection } = await stale(ctx);
    const outcome = await detectionsRepo.confirmExisting(
      db,
      detection,
      { id: acme, aliases: ['ACME'] },
      'Globex',
      by,
      audit,
    );
    expect(outcome).toBe('locked');
    expect(await one('SELECT status, matched_customer_id FROM detections')).toEqual({
      status: 'dismissed',
      matched_customer_id: null,
    });
    expect(
      JSON.parse((await one<{ aliases: string }>('SELECT aliases FROM customers'))!.aliases),
    ).toEqual(['ACME']);
    expect(await audits('detection.confirm')).toHaveLength(0);
  });

  it('confirm-new creates no customer, and dismiss changes nothing', async () => {
    const ctx = await setup();
    const { acme, detection } = await stale(ctx);
    const created = await detectionsRepo.confirmNew(
      db,
      detection,
      { id: newId(START), name: 'Globex Corp', aliases: [] },
      by,
      audit,
    );
    expect(created).toBe('locked');
    expect(await count('customers')).toBe(1);
    const dismissed = await detectionsRepo.dismiss(
      db,
      detection,
      'x',
      { name: 'Globex', normalized: 'globex' },
      by,
      { ...audit, action: 'detection.dismiss' },
    );
    expect(dismissed).toBe('locked');
    expect(await count('ignored_orgs')).toBe(0);
    expect(await one('SELECT status FROM detections')).toEqual({ status: 'dismissed' });
    void acme;
  });

  it('the published video stays Anonymised with no customer links', async () => {
    const ctx = await setup();
    const { acme, detection } = await stale(ctx);
    await detectionsRepo.confirmExisting(
      db,
      detection,
      { id: acme, aliases: [] },
      undefined,
      by,
      audit,
    );
    expect(await one('SELECT section FROM videos')).toEqual({ section: 'anonymised' });
    expect(await rows("SELECT id FROM detections WHERE status = 'confirmed'")).toEqual([]);
    expect(await count('video_customers')).toBe(0);
  });

  it('the route answers 409 for a published version', async () => {
    const ctx = await setup();
    const { acme, detectionIds } = await stale(ctx);
    const res = await call(ctx.app, 'POST', `/api/admin/detections/${detectionIds[0]}/resolve`, {
      cookie: ctx.admin.cookie,
      json: { action: 'confirm', customerId: acme },
    });
    expect(res.status).toBe(409);
  });
});

describe('customer aliases (cap enforced in SQL)', () => {
  const resolve = (ctx: Ctx, id: string, json: unknown) =>
    call(ctx.app, 'POST', `/api/admin/detections/${id}/resolve`, {
      cookie: ctx.admin.cookie,
      json,
    });
  const aliasesOf = async (id: string) =>
    JSON.parse(
      (await one<{ aliases: string }>('SELECT aliases FROM customers WHERE id = ?', id))!.aliases,
    );

  it('refuses a 21st alias with 409 and saves nothing', async () => {
    const ctx = await setup();
    const full = await seedCustomer(
      'Full',
      Array.from({ length: 20 }, (_, i) => `alias ${i}`),
    );
    const { detectionIds } = await seedVideo(ctx, { detections: [{ text: 'Brand New' }] });
    const res = await resolve(ctx, detectionIds[0]!, {
      action: 'confirm',
      customerId: full,
      addAlias: 'Brand New',
    });
    expect(res.status).toBe(409);
    expect((await aliasesOf(full)).length).toBe(20);
    expect(await one('SELECT status FROM detections')).toEqual({ status: 'pending' });
    expect(await audits('detection.confirm')).toHaveLength(0);
    // Without an alias the confirmation itself is fine.
    expect(
      (await resolve(ctx, detectionIds[0]!, { action: 'confirm', customerId: full })).status,
    ).toBe(200);
  });

  it('accepts the 20th alias', async () => {
    const ctx = await setup();
    const c = await seedCustomer(
      'Almost',
      Array.from({ length: 19 }, (_, i) => `alias ${i}`),
    );
    const { detectionIds } = await seedVideo(ctx, { detections: [{ text: 'Twentieth' }] });
    expect(
      (
        await resolve(ctx, detectionIds[0]!, {
          action: 'confirm',
          customerId: c,
          addAlias: 'Twentieth',
        })
      ).status,
    ).toBe(200);
    expect((await aliasesOf(c)).length).toBe(20);
    // The alias that fills the list must not cost the confirmation its audit row.
    expect(await audits('detection.confirm')).toHaveLength(1);
  });

  it('two stale snapshots both land (no lost update) and never exceed the cap', async () => {
    const ctx = await setup();
    const c = await seedCustomer(
      'Race',
      Array.from({ length: 18 }, (_, i) => `alias ${i}`),
    );
    const { detectionIds } = await seedVideo(ctx, {
      detections: [{ text: 'One' }, { text: 'Two' }, { text: 'Three' }],
    });
    const stale = await db.select().from(schema.customers);
    const snapshot = { id: c, aliases: stale[0]!.aliases };
    const dets = await Promise.all(detectionIds.map((id) => detectionsRepo.findById(db, id)));
    const outcomes = [];
    for (const [i, d] of dets.entries()) {
      outcomes.push(
        await detectionsRepo.confirmExisting(
          db,
          d!,
          snapshot,
          `New ${i}`,
          { userId: 'u', at: START },
          {
            actorType: 'user',
            action: 'detection.confirm',
            at: START,
          },
        ),
      );
    }
    expect(outcomes).toEqual(['ok', 'ok', 'aliases_full']);
    const aliases = await aliasesOf(c);
    expect(aliases).toHaveLength(20);
    expect(aliases.slice(-2)).toEqual(['New 0', 'New 1']);
    expect(await audits('detection.confirm')).toHaveLength(2);
  });
});

describe('audit metadata: customer and organisation names', () => {
  it('customer and ignored-org mutations record ids only', async () => {
    const ctx = await setup();
    const post = (path: string, json: unknown) =>
      call(ctx.app, 'POST', path, { cookie: ctx.admin.cookie, json });
    const customer = (
      await json(
        await post('/api/admin/customers', { name: 'Zorblax Industries', aliases: ['Zorb'] }),
      )
    ).customer;
    await call(ctx.app, 'PATCH', `/api/admin/customers/${customer.id}`, {
      cookie: ctx.admin.cookie,
      json: { name: 'Zorblax Holdings' },
    });
    const org = (await json(await post('/api/admin/ignored-orgs', { name: 'Quuxsoft Vendor' })))
      .ignoredOrg;
    await call(ctx.app, 'DELETE', `/api/admin/ignored-orgs/${org.id}`, {
      cookie: ctx.admin.cookie,
    });
    await call(ctx.app, 'DELETE', `/api/admin/customers/${customer.id}`, {
      cookie: ctx.admin.cookie,
    });
    const actions = (await rows<{ action: string }>('SELECT action FROM audit_log'))
      .map((r) => r.action)
      .sort();
    expect(actions).toEqual([
      'customer.create',
      'customer.delete',
      'customer.update',
      'ignored_org.create',
      'ignored_org.delete',
    ]);
    const all = JSON.stringify(await rows('SELECT metadata FROM audit_log'));
    for (const secret of ['Zorb', 'Quuxsoft']) expect(all).not.toContain(secret);
  });
});

describe('audit metadata', () => {
  it('never records detected organisation text or the dismissal reason', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const { detectionIds } = await seedVideo(ctx, {
      detections: [
        { text: 'Secret Client SA' },
        { text: 'Other Secret Co' },
        { text: 'Third Hidden Inc' },
      ],
    });
    const resolve = (id: string, json: unknown) =>
      call(ctx.app, 'POST', `/api/admin/detections/${id}/resolve`, {
        cookie: ctx.admin.cookie,
        json,
      });
    await resolve(detectionIds[0]!, {
      action: 'confirm',
      customerId: acme,
      addAlias: 'Secret Client',
    });
    await resolve(detectionIds[1]!, {
      action: 'dismiss',
      reason: 'Other Secret is our supplier',
      ignoreForever: true,
    });
    await resolve(detectionIds[2]!, {
      action: 'confirm',
      newCustomerName: 'Third Hidden Holdings',
    });
    const all = JSON.stringify(await rows('SELECT metadata FROM audit_log'));
    for (const secret of ['Secret Client', 'Other Secret', 'Third Hidden', 'supplier']) {
      expect(all).not.toContain(secret);
    }
    expect(await audits('detection.confirm')).toHaveLength(2);
  });
});

describe('share flagging in SQL', () => {
  it('flags and notifies for more shares than one statement could bind (no 100-parameter limit)', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const live = await seedVideo(ctx, {
      videoStatus: 'published',
      section: 'anonymised',
      versionStatus: 'ready',
      published: true,
    });
    const v2 = newId(START + 5);
    await env.DB.prepare(
      `INSERT INTO video_versions (id, video_id, number, status, created_at) VALUES (?, ?, 2, 'needs_review', ?)`,
    )
      .bind(v2, live.videoId, START + 5)
      .run();
    await env.DB.prepare('UPDATE videos SET current_version_id = ? WHERE id = ?')
      .bind(v2, live.videoId)
      .run();
    await db.insert(schema.detections).values({
      id: newId(START),
      versionId: v2,
      videoId: live.videoId,
      text: 'ACME',
      normalized: 'acme',
      matchedCustomerId: acme,
      source: 'speech',
      status: 'confirmed',
    });
    const ids: string[] = [];
    for (let i = 0; i < 120; i++) {
      const id = newId(START + i);
      ids.push(id);
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO shares (id, token_hash, created_by, created_at) VALUES (?, ?, ?, ?)',
        ).bind(id, `h${i}`, ctx.member.user.id, START),
        env.DB.prepare(
          'INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, 0)',
        ).bind(id, live.videoId),
      ]);
    }
    const res = await publish(ctx, live.videoId, { section: 'customers' });
    expect(res.status).toBe(200);
    expect(await one('SELECT count(*) AS n FROM shares WHERE flagged_at = ?', START)).toEqual({
      n: 120,
    });
    // member creator + the one admin, per share
    expect(await count('notifications')).toBe(240);
  });
});
