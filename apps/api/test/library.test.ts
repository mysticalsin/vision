import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAi, MemorySearchIndex } from '@vision/cf';
import { newId, posterKey, ROLE_IDS, signGrant, verifyGrant, type Ai } from '@vision/core';
import { createDb, schema, users, videos } from '@vision/db';
import { call, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

const START = 1_700_000_000_000;
const SERVICE_LINE = '01JSEED00000000000000DATA0';
const db = createDb(env.DB);
const ai = new FakeAi();
const SECRET = env.PLAYBACK_SECRET;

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
      'uploads',
      'video_rights',
      'video_versions',
      'videos',
      'customers',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare(`DELETE FROM taxonomy_terms WHERE id NOT LIKE '01JSEED%'`),
  ]);
});

// ------------------------------------------------------------------ helpers

const clock = { t: START, now: () => clock.t };

async function setup() {
  clock.t = START;
  const search = new MemorySearchIndex();
  const deps = testDeps({ search, clock });
  const app = testApp(deps);
  const admin = await signedIn(deps, 'admin');
  const member = await signedIn(deps, 'member');
  return { app, deps, search, admin, member };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

const MASTER =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720\n720p/index.m3u8\n' +
  '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480\n480p/index.m3u8\n';
const RENDITION =
  '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.000,\nseg_00000.ts\n#EXTINF:4.000,\nseg_00001.ts\n#EXT-X-ENDLIST\n';

interface SeedChunk {
  kind?: 'transcript' | 'ocr' | 'summary';
  startMs?: number | null;
  text: string;
  /** Embed this text for the vector instead of the chunk text (to separate the two search sides). */
  vectorText?: string;
}

interface SeedOptions {
  title?: string;
  status?: 'processing' | 'needs_review' | 'published' | 'archived';
  section?: 'customers' | 'anonymised';
  publishedAt?: number;
  serviceLineId?: string | null;
  offerId?: string | null;
  language?: string | null;
  ownerId?: string | null;
  customerIds?: string[];
  useCaseIds?: string[];
  durationMs?: number;
  poster?: boolean;
  chunks?: SeedChunk[];
  summary?: string;
  chapters?: { startMs: number; title: string }[];
  transcript?: { startMs: number; endMs: number; text: string }[];
}

/** A video with one version that is, for a published video, the published one; HLS and poster objects in R2. */
async function seedVideo(ctx: Ctx, opts: SeedOptions = {}) {
  const videoId = newId(START);
  const versionId = newId(START);
  const status = opts.status ?? 'published';
  const title = opts.title ?? 'Invoice matching';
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
    `UPDATE video_versions SET status = 'ready', hls_prefix = ?, poster_key = ?, duration_ms = ? WHERE id = ?`,
  )
    .bind(
      hlsPrefix,
      opts.poster === false ? null : posterKey(videoId, versionId),
      opts.durationMs ?? 90_000,
      versionId,
    )
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = ?, section = ?, service_line_id = ?, offer_id = ?, language = ?, owner_user_id = ?,
       published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(
      status,
      opts.section ?? 'customers',
      opts.serviceLineId === undefined ? SERVICE_LINE : opts.serviceLineId,
      opts.offerId ?? null,
      opts.language === undefined ? 'en' : opts.language,
      opts.ownerId === undefined ? ctx.admin.user.id : opts.ownerId,
      status === 'published' || status === 'archived' ? versionId : null,
      status === 'published' || status === 'archived' ? (opts.publishedAt ?? START) : null,
      videoId,
    )
    .run();
  for (const customerId of opts.customerIds ?? []) {
    await db.insert(schema.videoCustomers).values({ videoId, customerId });
  }
  for (const termId of opts.useCaseIds ?? []) {
    await db.insert(schema.videoUseCases).values({ videoId, termId });
  }
  await db.insert(schema.videoAnalysis).values({
    versionId,
    summary: opts.summary ?? `Summary of ${title}`,
    chapters: opts.chapters ?? [{ startMs: 0, title: 'Intro' }],
    transcript: opts.transcript ?? [{ startMs: 0, endMs: 1000, text: 'Hello' }],
    createdAt: START,
  });
  await seedChunks(ctx, videoId, versionId, opts.chunks ?? []);

  await env.BUCKET.put(posterKey(videoId, versionId), `POSTER-${title}`, {
    httpMetadata: { contentType: 'image/jpeg' },
  });
  await env.BUCKET.put(`${hlsPrefix}master.m3u8`, MASTER);
  for (const r of ['720p', '480p']) {
    await env.BUCKET.put(`${hlsPrefix}${r}/index.m3u8`, RENDITION);
    await env.BUCKET.put(`${hlsPrefix}${r}/seg_00000.ts`, `SEG-${title}-0123456789`);
    await env.BUCKET.put(`${hlsPrefix}${r}/seg_00001.ts`, `SEG-${title}-second`);
  }
  return { videoId, versionId, title, hlsPrefix };
}

async function seedChunks(ctx: Ctx, videoId: string, versionId: string, chunks: SeedChunk[]) {
  const vectors = await ai.embed(chunks.map((c) => c.vectorText ?? c.text));
  for (const [i, c] of chunks.entries()) {
    const id = `${versionId}:c${i}`;
    await db.insert(schema.searchChunks).values({
      id,
      videoId,
      versionId,
      kind: c.kind ?? 'transcript',
      startMs: c.startMs === undefined ? i * 1000 : c.startMs,
      endMs: null,
      text: c.text,
    });
    await ctx.search.upsert([{ id, videoId, vector: vectors[i] ?? [] }]);
  }
}

/** A second version on the same video, not published (e.g. a replacement in review). */
async function seedReplacementVersion(ctx: Ctx, videoId: string, chunks: SeedChunk[]) {
  const versionId = newId(START);
  await db.insert(schema.videoVersions).values({
    id: versionId,
    videoId,
    number: 2,
    status: 'needs_review',
    createdAt: START,
  });
  await seedChunks(ctx, videoId, versionId, chunks);
  return versionId;
}

async function seedCustomer(name: string) {
  const id = newId(START);
  await db.insert(schema.customers).values({ id, name, aliases: [], createdAt: START });
  return id;
}

async function seedTerm(kind: 'offer' | 'use_case', name: string) {
  const id = newId(START);
  await db
    .insert(schema.taxonomyTerms)
    .values({ id, kind, name, slug: name.toLowerCase(), createdAt: START });
  return id;
}

const get = (ctx: Ctx, path: string, who: { cookie: string } | null = ctx.member) =>
  call(ctx.app, 'GET', path, who ? { cookie: who.cookie } : {});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: bodies are asserted field by field
async function json<T = Record<string, any>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/** Body as text without Response.text()'s warning about non-text content types. */
const textOf = async (res: Response) => new TextDecoder().decode(await res.arrayBuffer());

const ids = (items: { id: string }[]) => items.map((i) => i.id);

// ------------------------------------------------------------------ library

describe('GET /api/library', () => {
  it('requires a signed-in staff member', async () => {
    const ctx = await setup();
    for (const path of [
      '/api/library',
      '/api/library/customers',
      '/api/search?q=x',
      `/api/videos/${newId(START)}`,
      `/api/videos/${newId(START)}/poster`,
    ]) {
      expect((await get(ctx, path, null)).status, path).toBe(401);
    }
    const noSession = await call(ctx.app, 'POST', `/api/videos/${newId(START)}/playback-grant`);
    expect(noSession.status).toBe(401);
  });

  it('lists published videos only, newest first, as cards', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME Logistics');
    const offer = await seedTerm('offer', 'Audit');
    const old = await seedVideo(ctx, { title: 'Older', publishedAt: START });
    const fresh = await seedVideo(ctx, {
      title: 'Fresh',
      publishedAt: START + 5000,
      customerIds: [acme],
      offerId: offer,
      durationMs: 123_000,
    });
    await seedVideo(ctx, { title: 'In review', status: 'needs_review' });
    await seedVideo(ctx, { title: 'Archived', status: 'archived' });
    await seedVideo(ctx, { title: 'Processing', status: 'processing' });
    await seedVideo(ctx, { title: 'No poster', poster: false, publishedAt: START + 1 });

    const res = await get(ctx, '/api/library');
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.items.map((v: { title: string }) => v.title)).toEqual([
      'Fresh',
      'No poster',
      'Older',
    ]);
    expect(body.nextCursor).toBeNull();
    expect(body.items[0]).toEqual({
      id: fresh.videoId,
      title: 'Fresh',
      section: 'customers',
      posterUrl: `/api/videos/${fresh.videoId}/poster`,
      durationMs: 123_000,
      serviceLine: { id: SERVICE_LINE, name: 'Data & AI' },
      offer: { id: offer, name: 'Audit' },
      language: 'en',
      customers: [{ id: acme, name: 'ACME Logistics' }],
      customerOverflow: 0,
      ownerName: ctx.admin.user.email,
      publishedAt: START + 5000,
    });
    expect(body.items[1].posterUrl).toBeNull();
    expect(body.items[2].id).toBe(old.videoId);
    // Cards never carry storage keys or analysis.
    expect(JSON.stringify(body)).not.toMatch(/versions\/|hls|summary|transcript/);
  });

  it('shows the owner name when the user has one', async () => {
    const ctx = await setup();
    const named = await users.create(ctx.deps.db, {
      email: 'rita@mantu.com',
      name: 'Rita Owner',
      role: 'member',
      createdAt: START,
    });
    await seedVideo(ctx, { ownerId: named.id });
    await seedVideo(ctx, { ownerId: null, publishedAt: START + 1 });
    const body = await json(await get(ctx, '/api/library'));
    expect(body.items.map((v: { ownerName: string | null }) => v.ownerName)).toEqual([
      null,
      'Rita Owner',
    ]);
  });

  it('filters by section, service line, offer, use case, language, owner and customer', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('ACME');
    const globex = await seedCustomer('Globex');
    const offer = await seedTerm('offer', 'Audit');
    const useCase = await seedTerm('use_case', 'Finance');
    const other = await users.create(ctx.deps.db, {
      email: 'other@mantu.com',
      role: 'member',
      createdAt: START,
    });
    const a = await seedVideo(ctx, {
      title: 'A',
      customerIds: [acme],
      offerId: offer,
      useCaseIds: [useCase],
      language: 'fr',
      ownerId: other.id,
      publishedAt: START + 1,
    });
    const b = await seedVideo(ctx, {
      title: 'B',
      section: 'anonymised',
      serviceLineId: null,
      customerIds: [globex],
      publishedAt: START + 2,
    });
    const q = async (query: string) =>
      ids((await json(await get(ctx, `/api/library?${query}`))).items);

    expect(await q('section=anonymised')).toEqual([b.videoId]);
    expect(await q('section=customers')).toEqual([a.videoId]);
    expect(await q(`serviceLine=${SERVICE_LINE}`)).toEqual([a.videoId]);
    expect(await q(`offer=${offer}`)).toEqual([a.videoId]);
    expect(await q(`useCase=${useCase}`)).toEqual([a.videoId]);
    expect(await q('language=fr')).toEqual([a.videoId]);
    expect(await q(`owner=${other.id}`)).toEqual([a.videoId]);
    expect(await q(`customer=${globex}`)).toEqual([b.videoId]);
    expect(await q(`customer=${acme}&section=anonymised`)).toEqual([]);
    expect(await q('')).toEqual([b.videoId, a.videoId]);
  });

  it('rejects malformed filters and cursors', async () => {
    const ctx = await setup();
    for (const query of [
      'section=public',
      'customer=not-an-id',
      'cursor=abc',
      'limit=0',
      'limit=101',
      `owner=${'z'.repeat(26)}`,
    ]) {
      expect((await get(ctx, `/api/library?${query}`)).status, query).toBe(400);
    }
  });

  it('pages with a cursor: no gaps, no repeats, ties broken by id', async () => {
    const ctx = await setup();
    const created = [];
    for (let i = 0; i < 5; i++) {
      // Two pairs share a publication time.
      created.push(
        await seedVideo(ctx, { title: `V${i}`, publishedAt: START + Math.floor(i / 2) }),
      );
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const res = await get(ctx, `/api/library?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      const body = await json(res);
      seen.push(...ids(body.items));
      cursor = body.nextCursor;
      if (!cursor) break;
      expect(body.items).toHaveLength(2);
    }
    expect(new Set(seen).size).toBe(5);
    expect(seen).toHaveLength(5);
    expect([...seen].sort()).toEqual(created.map((c) => c.videoId).sort());
  });

  it('access default: an internal audience video is listed for a signed-in member', async () => {
    const ctx = await setup();
    const memberRoles = await env.DB.prepare(
      `SELECT role_id FROM user_roles WHERE user_id = ? ORDER BY role_id`,
    )
      .bind(ctx.member.user.id)
      .all<{ role_id: string }>();
    expect(ctx.member.user.role).toBe('member');
    expect(memberRoles.results.map((row) => row.role_id)).toEqual([ROLE_IDS.manager]);

    const video = await seedVideo(ctx, {
      title: 'Quarterly briefing',
      ownerId: ctx.admin.user.id,
    });
    expect(ctx.member.user.id).not.toBe(ctx.admin.user.id);
    // `internal` is the rights audience field. The library query does not read it.
    await env.DB.prepare(
      `INSERT INTO video_rights (video_id, status, audience, channels, updated_at)
       VALUES (?, 'cleared', 'internal', '[]', ?)`,
    )
      .bind(video.videoId, START)
      .run();
    expect(
      (
        await env.DB.prepare(`SELECT audience FROM video_rights WHERE video_id = ?`)
          .bind(video.videoId)
          .first<{ audience: string }>()
      )?.audience,
    ).toBe('internal');

    const res = await get(ctx, '/api/library');
    expect(res.status).toBe(200);
    expect(ids((await json(res)).items)).toContain(video.videoId);
  });

  it('access default: an unreviewed internal video is listed for a Manager', async () => {
    const ctx = await setup();
    const memberRoles = await env.DB.prepare(
      `SELECT role_id FROM user_roles WHERE user_id = ? ORDER BY role_id`,
    )
      .bind(ctx.member.user.id)
      .all<{ role_id: string }>();
    expect(ctx.member.user.role).toBe('member');
    expect(memberRoles.results.map((row) => row.role_id)).toEqual([ROLE_IDS.manager]);

    const video = await seedVideo(ctx, {
      title: 'Unreviewed briefing',
      ownerId: ctx.admin.user.id,
    });
    expect(ctx.member.user.id).not.toBe(ctx.admin.user.id);
    await env.DB.prepare(
      `INSERT INTO video_rights (video_id, status, audience, channels, updated_at)
       VALUES (?, 'unreviewed', 'internal', '[]', ?)`,
    )
      .bind(video.videoId, START)
      .run();
    expect(
      await env.DB.prepare(`SELECT status, audience FROM video_rights WHERE video_id = ?`)
        .bind(video.videoId)
        .first<{ status: string; audience: string }>(),
    ).toEqual({ status: 'unreviewed', audience: 'internal' });

    const res = await get(ctx, '/api/library', ctx.member);
    expect(res.status).toBe(200);
    expect(ids((await json(res)).items)).toContain(video.videoId);
  });

  it('access default: a published video with no rights row is listed for a Manager', async () => {
    const ctx = await setup();
    const memberRoles = await env.DB.prepare(
      `SELECT role_id FROM user_roles WHERE user_id = ? ORDER BY role_id`,
    )
      .bind(ctx.member.user.id)
      .all<{ role_id: string }>();
    expect(ctx.member.user.role).toBe('member');
    expect(memberRoles.results.map((row) => row.role_id)).toEqual([ROLE_IDS.manager]);

    const video = await seedVideo(ctx, {
      title: 'Published with no rights',
      ownerId: ctx.admin.user.id,
    });
    expect(ctx.member.user.id).not.toBe(ctx.admin.user.id);
    expect(
      await env.DB.prepare(`SELECT video_id FROM video_rights WHERE video_id = ?`)
        .bind(video.videoId)
        .first(),
    ).toBeNull();

    const res = await get(ctx, '/api/library', ctx.member);
    expect(res.status).toBe(200);
    expect(ids((await json(res)).items)).toContain(video.videoId);
  });

  it('orders card names case-insensitively and breaks a tie with the id', async () => {
    const ctx = await setup();
    const lower = newId(START);
    const upper = newId(START + 1);
    await db.insert(schema.customers).values([
      { id: lower, name: 'beta', aliases: [], createdAt: START },
      { id: upper, name: 'Beta', aliases: [], createdAt: START + 1 },
    ]);
    const video = await seedVideo(ctx, { customerIds: [upper, lower] });
    const body = await json(await get(ctx, `/api/videos/${video.videoId}`));
    expect(body.customers.map((c: { id: string }) => c.id)).toEqual([lower, upper]);
  });

  it('reports how many customer names did not fit, without a synthetic customer', async () => {
    const ctx = await setup();
    const names = ['Alpha', 'Beta', 'Delta', 'Epsilon', 'Gamma'];
    const ids = new Map<string, string>();
    for (const name of names) ids.set(name, await seedCustomer(name));
    await seedVideo(ctx, {
      title: 'Long',
      customerIds: names.map((name) => ids.get(name) ?? ''),
    });
    const body = await json(await get(ctx, '/api/library'));
    const card = body.items.find((item: { title: string }) => item.title === 'Long');
    expect(card.customers.map((c: { name: string }) => c.name)).toEqual(['Alpha', 'Beta', 'Delta']);
    expect(card.customers.map((c: { id: string }) => c.id)).not.toContain('more');
    expect(card.customerOverflow).toBe(2);
  });

  it('caps customer names on a card at three, then +N more', async () => {
    const ctx = await setup();
    const few = ['Ada', 'Bea', 'Cara'];
    const many = ['Alpha', 'Beta', 'Delta', 'Epsilon', 'Gamma'];
    const fewIds = [];
    for (const name of few) fewIds.push(await seedCustomer(name));
    const manyIds = new Map<string, string>();
    for (const name of many) manyIds.set(name, await seedCustomer(name));
    const short = await seedVideo(ctx, { title: 'Short', customerIds: fewIds, publishedAt: START });
    const long = await seedVideo(ctx, {
      title: 'Long',
      customerIds: many.map((name) => manyIds.get(name) ?? ''),
      publishedAt: START + 1,
    });

    const body = await json(await get(ctx, '/api/library'));
    const card = (title: string) =>
      body.items.find((item: { title: string }) => item.title === title);
    expect(card('Short').customers.map((c: { name: string }) => c.name)).toEqual(few);
    expect(card('Long').customers.map((c: { name: string }) => c.name)).toEqual([
      'Alpha',
      'Beta',
      'Delta',
    ]);
    expect(card('Long').customerOverflow).toBe(2);
    expect(
      card('Long')
        .customers.slice(0, 3)
        .map((c: { id: string }) => c.id),
    ).toEqual([manyIds.get('Alpha'), manyIds.get('Beta'), manyIds.get('Delta')]);
    expect(card('Long').id).toBe(long.videoId);
    expect(card('Short').id).toBe(short.videoId);
  });
});

describe('GET /api/library/customers', () => {
  it('lists customers with at least one published video and the count, A to Z', async () => {
    const ctx = await setup();
    const acme = await seedCustomer('acme logistics');
    const globex = await seedCustomer('Globex');
    const onlyArchived = await seedCustomer('Hidden Corp');
    await seedCustomer('Nobody');
    await seedVideo(ctx, { customerIds: [globex, acme] });
    await seedVideo(ctx, { customerIds: [globex], publishedAt: START + 1 });
    await seedVideo(ctx, { status: 'archived', customerIds: [onlyArchived, acme] });
    await seedVideo(ctx, { status: 'needs_review', customerIds: [onlyArchived] });

    const res = await get(ctx, '/api/library/customers');
    expect(res.status).toBe(200);
    expect((await json(res)).items).toEqual([
      { id: acme, name: 'acme logistics', videoCount: 1 },
      { id: globex, name: 'Globex', videoCount: 2 },
    ]);
  });

  it('rejects a cursor that was minted for a different search', async () => {
    const ctx = await setup();
    const alpha = await seedCustomer('Alpha');
    const beta = await seedCustomer('Beta');
    await seedVideo(ctx, { customerIds: [alpha, beta] });
    const first = await json(await get(ctx, '/api/library/customers?limit=1'));
    expect(typeof first.nextCursor).toBe('string');
    const crossed = await get(
      ctx,
      `/api/library/customers?limit=1&q=beta&cursor=${encodeURIComponent(first.nextCursor)}`,
    );
    expect(crossed.status).toBe(400);
    const same = await get(
      ctx,
      `/api/library/customers?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
    );
    expect(same.status).toBe(200);
  });

  it('marks the customer directory private and uncached', async () => {
    const ctx = await setup();
    const ok = await get(ctx, '/api/library/customers');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    const bad = await get(ctx, '/api/library/customers?limit=101');
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cache-control')).toBe('private, no-store');
  });

  it('pages names of 120 and 121 characters', async () => {
    const ctx = await setup();
    const names = ['A'.repeat(120), 'B'.repeat(121), 'C'];
    const ids = names.map((_, i) => newId(START + i));
    await db
      .insert(schema.customers)
      .values(
        names.map((name, i) => ({
          id: ids[i] ?? '',
          name,
          aliases: [] as string[],
          createdAt: START,
        })),
      );
    await seedVideo(ctx, { customerIds: ids });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 4; page++) {
      const res = await get(
        ctx,
        `/api/library/customers?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(res.status, `page ${page} cursor ${cursor ?? 'start'}`).toBe(200);
      const body = await json(res);
      seen.push(`${body.items[0].name.length}:${body.items[0].name[0]}`);
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(['120:A', '121:B', '1:C']);
    expect(cursor).toBeNull();
  });

  it('rejects a limit past the hard maximum and a cursor that is not a page mark', async () => {
    const ctx = await setup();
    expect((await get(ctx, '/api/library/customers?limit=0')).status).toBe(400);
    expect((await get(ctx, '/api/library/customers?limit=101')).status).toBe(400);
    expect((await get(ctx, '/api/library/customers?limit=50.5')).status).toBe(400);
    expect((await get(ctx, '/api/library/customers?cursor=not-a-cursor')).status).toBe(400);
    expect((await get(ctx, `/api/library/customers?q=${'a'.repeat(121)}`)).status).toBe(400);
  });

  it('pages with a stable cursor, and search finds a customer past the first page', async () => {
    const ctx = await setup();
    const percent = await seedCustomer('100% Done');
    const lower = await seedCustomer('acme');
    const upper = await seedCustomer('Acme');
    const beta = await seedCustomer('Beta');
    await seedVideo(ctx, { customerIds: [percent, lower, upper, beta] });

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 6; page++) {
      const res = await get(
        ctx,
        `/api/library/customers?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(res.status, page === 0 ? 'first page' : `page after ${cursor}`).toBe(200);
      const body = await json(res);
      expect(body.total).toBe(4);
      expect(body.items).toHaveLength(1);
      seen.push(body.items[0].name);
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    // Case-insensitive name, then id. `100% Done` sorts before the letters. The two Acmes
    // share a timestamp, so the tie-break follows whichever id `newId` minted first.
    const tie = [
      { id: lower, name: 'acme' },
      { id: upper, name: 'Acme' },
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(seen).toEqual(['100% Done', tie[0]?.name, tie[1]?.name, 'Beta']);
    expect(cursor).toBeNull();

    const found = await json(await get(ctx, '/api/library/customers?q=beta&limit=1'));
    expect(found.total).toBe(1);
    expect(found.items).toEqual([{ id: beta, name: 'Beta', videoCount: 1 }]);
    expect(found.nextCursor).toBeNull();

    const wild = await json(
      await get(ctx, `/api/library/customers?q=${encodeURIComponent('%')}&limit=50`),
    );
    expect(wild.total).toBe(1);
    expect(wild.items.map((item: { name: string }) => item.name)).toEqual(['100% Done']);

    const jose = await seedCustomer('QA José');
    const scored = await seedCustomer('a_b');
    const slashed = await seedCustomer('a\\b');
    await seedVideo(ctx, { customerIds: [jose, scored, slashed], publishedAt: START + 1 });
    for (const q of ['jose', 'JOSE', 'José']) {
      const foundJose = await json(
        await get(ctx, `/api/library/customers?q=${encodeURIComponent(q)}`),
      );
      expect(
        foundJose.items.map((item: { name: string }) => item.name),
        q,
      ).toEqual(['QA José']);
    }
    const underscore = await json(
      await get(ctx, `/api/library/customers?q=${encodeURIComponent('_')}`),
    );
    expect(underscore.items.map((item: { name: string }) => item.name)).toEqual(['a_b']);
    const slash = await json(
      await get(ctx, `/api/library/customers?q=${encodeURIComponent('\\')}`),
    );
    expect(slash.items.map((item: { name: string }) => item.name)).toEqual(['a\\b']);

    const both = await json(await get(ctx, '/api/library/customers?q=acme&limit=1'));
    expect(both.total).toBe(2);
    expect(both.items).toHaveLength(1);
    expect(both.nextCursor).toEqual(expect.any(String));
  });

  it('returns a bounded page of 1,500 customers and a cursor that walks every name once', async () => {
    const ctx = await setup();
    const video = await seedVideo(ctx, { title: 'Directory' });
    const names: string[] = [];
    const customerInserts = [];
    const linkInserts = [];
    for (let i = 0; i < 1500; i++) {
      const id = newId(START + i);
      const name = `Cust ${String(i).padStart(4, '0')}`;
      names.push(name);
      customerInserts.push(
        env.DB.prepare(
          'INSERT INTO customers (id, name, aliases, created_at) VALUES (?, ?, ?, ?)',
        ).bind(id, name, '[]', START),
      );
      linkInserts.push(
        env.DB.prepare('INSERT INTO video_customers (video_id, customer_id) VALUES (?, ?)').bind(
          video.videoId,
          id,
        ),
      );
    }
    for (let i = 0; i < customerInserts.length; i += 80) {
      await env.DB.batch(customerInserts.slice(i, i + 80));
    }
    for (let i = 0; i < linkInserts.length; i += 80) {
      await env.DB.batch(linkInserts.slice(i, i + 80));
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await get(
        ctx,
        `/api/library/customers${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body.total).toBe(1500);
      expect(body.items.length).toBeGreaterThan(0);
      expect(body.items.length).toBeLessThanOrEqual(50);
      expect(JSON.stringify(body).length).toBeLessThan(20_000);
      if (pages === 0) {
        expect(body.items).toHaveLength(50);
        expect(body.items[0].name).toBe('Cust 0000');
        expect(body.items.map((item: { name: string }) => item.name)).not.toContain('Cust 1499');
      }
      seen.push(...body.items.map((item: { name: string }) => item.name));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(30);
    expect(seen).toEqual(names);

    const found = await json(await get(ctx, '/api/library/customers?q=Cust%201499'));
    expect(found.total).toBe(1);
    expect(found.items.map((item: { name: string }) => item.name)).toEqual(['Cust 1499']);
    expect(found.nextCursor).toBeNull();
  }, 60_000);
});

describe('GET /api/taxonomy', () => {
  it('requires a signed-in staff member', async () => {
    const ctx = await setup();
    expect((await get(ctx, '/api/taxonomy', null)).status).toBe(401);
  });

  it('lists the filter choices a member can use: active terms, languages and owners of published videos', async () => {
    const ctx = await setup();
    const offer = await seedTerm('offer', 'Audit');
    const retired = await seedTerm('offer', 'Retired offer');
    await env.DB.prepare('UPDATE taxonomy_terms SET active = 0 WHERE id = ?').bind(retired).run();
    const useCase = await seedTerm('use_case', 'Finance');
    await seedVideo(ctx, { language: 'fr', ownerId: ctx.member.user.id });
    await seedVideo(ctx, { language: 'en', ownerId: ctx.admin.user.id });
    await seedVideo(ctx, { language: 'en', ownerId: ctx.admin.user.id, publishedAt: START + 1 });
    // Unpublished videos contribute neither a language nor an owner.
    await seedVideo(ctx, { status: 'needs_review', language: 'de', ownerId: null });
    await seedVideo(ctx, { status: 'archived', language: 'es' });

    const res = await get(ctx, '/api/taxonomy');
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.serviceLines).toEqual([{ id: SERVICE_LINE, name: 'Data & AI' }]);
    expect(body.offers).toEqual([{ id: offer, name: 'Audit' }]);
    expect(body.useCases).toEqual([{ id: useCase, name: 'Finance' }]);
    expect(body.languages).toEqual(['en', 'fr']);
    expect(ids(body.owners).sort()).toEqual([ctx.admin.user.id, ctx.member.user.id].sort());
    expect(Object.keys(body.owners[0]).sort()).toEqual(['id', 'name']);
  });
});

describe('GET /api/videos/:id', () => {
  it('returns the card with summary, chapters, transcript and use cases of the published version', async () => {
    const ctx = await setup();
    const useCase = await seedTerm('use_case', 'Finance');
    const v = await seedVideo(ctx, {
      title: 'Invoice matching',
      useCaseIds: [useCase],
      summary: 'How invoices are matched.',
      chapters: [
        { startMs: 0, title: 'Intro' },
        { startMs: 30_000, title: 'Matching' },
      ],
      transcript: [
        { startMs: 0, endMs: 4000, text: 'Welcome.' },
        { startMs: 4000, endMs: 9000, text: 'Matching invoices.' },
      ],
    });
    const res = await get(ctx, `/api/videos/${v.videoId}`);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({
      id: v.videoId,
      title: 'Invoice matching',
      posterUrl: `/api/videos/${v.videoId}/poster`,
      summary: 'How invoices are matched.',
      chapters: [
        { startMs: 0, title: 'Intro' },
        { startMs: 30_000, title: 'Matching' },
      ],
      transcript: [
        { startMs: 0, endMs: 4000, text: 'Welcome.' },
        { startMs: 4000, endMs: 9000, text: 'Matching invoices.' },
      ],
      useCases: [{ id: useCase, name: 'Finance' }],
    });
    expect(JSON.stringify(body)).not.toMatch(/hls|source|\.mp4/);
  });

  it('is 404, never 403, for anything not published: no existence leak', async () => {
    const ctx = await setup();
    const review = await seedVideo(ctx, { status: 'needs_review' });
    const archived = await seedVideo(ctx, { status: 'archived' });
    const processing = await seedVideo(ctx, { status: 'processing' });
    const deletedId = (await seedVideo(ctx)).videoId;
    await env.DB.prepare(
      `UPDATE videos SET status = 'deleted', published_version_id = NULL WHERE id = ?`,
    )
      .bind(deletedId)
      .run();
    const unknown = newId(START);
    for (const who of [ctx.member, ctx.admin]) {
      for (const id of [review.videoId, archived.videoId, processing.videoId, deletedId, unknown]) {
        const res = await get(ctx, `/api/videos/${id}`, who);
        expect(res.status, id).toBe(404);
        expect(await json(res)).toEqual({
          error: { code: 'not_found', message: expect.any(String) },
        });
      }
    }
    expect((await get(ctx, '/api/videos/not-a-ulid')).status).toBe(404);
  });

  it('shows the published version, not a newer one in review', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { summary: 'Published summary' });
    const next = await seedReplacementVersion(ctx, v.videoId, []);
    await db
      .insert(schema.videoAnalysis)
      .values({ versionId: next, summary: 'Draft summary', createdAt: START });
    await env.DB.prepare('UPDATE videos SET current_version_id = ? WHERE id = ?')
      .bind(next, v.videoId)
      .run();
    const body = await json(await get(ctx, `/api/videos/${v.videoId}`));
    expect(body.summary).toBe('Published summary');
  });
});

describe('GET /api/videos/:id/poster', () => {
  it('streams the published poster, cached privately for five minutes', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Pictured' });
    const res = await get(ctx, `/api/videos/${v.videoId}/poster`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(await textOf(res)).toBe('POSTER-Pictured');
  });

  it('is 404 for unpublished videos, videos without a poster and unknown ids', async () => {
    const ctx = await setup();
    const review = await seedVideo(ctx, { status: 'needs_review' });
    const archived = await seedVideo(ctx, { status: 'archived' });
    const bare = await seedVideo(ctx, { poster: false });
    const noObject = await seedVideo(ctx);
    await env.BUCKET.delete(posterKey(noObject.videoId, noObject.versionId));
    for (const id of [
      review.videoId,
      archived.videoId,
      bare.videoId,
      noObject.videoId,
      newId(START),
    ]) {
      expect((await get(ctx, `/api/videos/${id}/poster`)).status, id).toBe(404);
    }
  });
});

// ------------------------------------------------------------------ search

describe('GET /api/search', () => {
  it('allows 60 searches per minute per user; the 61st is 429, a colleague and the next minute are fine', async () => {
    const ctx = await setup();
    const colleague = await signedIn(ctx.deps, 'member');
    for (let i = 0; i < 60; i += 1) {
      expect((await get(ctx, '/api/search?q=invoice')).status).toBe(200);
    }
    const over = await get(ctx, '/api/search?q=invoice');
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).not.toBeNull();
    expect(await json(over)).toMatchObject({ error: { code: 'rate_limited' } });
    expect((await get(ctx, '/api/search?q=invoice', colleague)).status).toBe(200);
    clock.t = START + 60_000;
    expect((await get(ctx, '/api/search?q=invoice')).status).toBe(200);
  });

  it('ranks the matching video first and returns the chunk time and a snippet', async () => {
    const ctx = await setup();
    const hit = await seedVideo(ctx, {
      title: 'Invoice matching',
      chunks: [
        { startMs: 0, text: 'Welcome to this walkthrough of our finance tooling.' },
        {
          startMs: 61_000,
          text: 'Now the invoice matching engine pairs every invoice with a purchase order.',
        },
      ],
    });
    await seedVideo(ctx, {
      title: 'Onboarding',
      chunks: [{ startMs: 0, text: 'How new colleagues get their laptops and badges.' }],
    });

    const res = await get(ctx, '/api/search?q=invoice');
    expect(res.status).toBe(200);
    const { items } = await json(res);
    expect(items[0].video.id).toBe(hit.videoId);
    expect(items[0].video.title).toBe('Invoice matching');
    expect(items[0].ms).toBe(61_000);
    expect(items[0].snippet).toContain('invoice matching engine');
    expect(items[0].snippet.length).toBeLessThanOrEqual(200);
    expect(typeof items[0].score).toBe('number');
    expect(items.filter((i: { video: { id: string } }) => i.video.id === hit.videoId)).toHaveLength(
      1,
    );
  });

  it('returns nothing when the query has no words', async () => {
    const ctx = await setup();
    await seedVideo(ctx, {
      chunks: [
        { startMs: 0, text: 'Invoice matching engine pairs every invoice with a purchase order.' },
      ],
    });
    const { items } = await json(await get(ctx, `/api/search?q=${encodeURIComponent('...')}`));
    expect(items).toEqual([]);
  });

  it('finds a video by meaning alone through the vector side, with the chunk start as snippet', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, {
      chunks: [
        {
          startMs: 42_000,
          text: 'Totally different words in the stored text that never match the query tokens.',
          vectorText: 'zzz semantic twin',
        },
      ],
    });
    const { items } = await json(
      await get(ctx, `/api/search?q=${encodeURIComponent('zzz semantic twin')}`),
    );
    expect(items).toHaveLength(1);
    expect(items[0].video.id).toBe(v.videoId);
    expect(items[0].ms).toBe(42_000);
    expect(items[0].snippet.startsWith('Totally different words')).toBe(true);
  });

  it('hides unpublished, archived, deleted, stale and replacement-version chunks', async () => {
    const ctx = await setup();
    const live = await seedVideo(ctx, {
      title: 'Live',
      chunks: [{ startMs: 5000, text: 'invoice basics' }],
    });
    await seedVideo(ctx, {
      title: 'Review',
      status: 'needs_review',
      chunks: [{ text: 'invoice review draft' }],
    });
    await seedVideo(ctx, {
      title: 'Archived',
      status: 'archived',
      chunks: [{ text: 'invoice archive' }],
    });
    await seedVideo(ctx, {
      title: 'Processing',
      status: 'processing',
      chunks: [{ text: 'invoice processing' }],
    });
    const deleted = await seedVideo(ctx, {
      title: 'Deleted',
      chunks: [{ text: 'invoice deleted' }],
    });
    await env.DB.prepare(
      `UPDATE videos SET status = 'deleted', published_version_id = NULL WHERE id = ?`,
    )
      .bind(deleted.videoId)
      .run();
    // A published video whose replacement version is in review: its chunks must not surface, not even for the
    // video that otherwise is visible.
    await seedReplacementVersion(ctx, live.videoId, [
      { startMs: 99_000, text: 'invoice replacement cut' },
    ]);
    // A vector whose chunk row no longer exists.
    await ctx.search.upsert([
      {
        id: 'ghost-chunk',
        videoId: live.videoId,
        vector: (await ai.embed(['invoice ghost']))[0] ?? [],
      },
    ]);

    for (const q of ['invoice', 'invoice ghost', 'invoice replacement cut']) {
      const { items } = await json(await get(ctx, `/api/search?q=${encodeURIComponent(q)}`));
      expect(
        items.map((i: { video: { title: string } }) => i.video.title),
        q,
      ).toEqual(['Live']);
      expect(items[0].ms).toBe(5000);
    }
  });

  it('never lets user text act as FTS syntax (no 500 from MATCH), and prefix-matches the last word', async () => {
    const ctx = await setup();
    const hit = await seedVideo(ctx, { title: 'Hit', chunks: [{ text: 'alpha beta gamma' }] });
    await seedVideo(ctx, { title: 'Miss', chunks: [{ text: 'delta epsilon' }] });
    for (const q of [
      'alpha" OR "',
      '*',
      'alpha AND',
      'NEAR(alpha beta, 2)',
      '"',
      '(',
      'a:b',
      '-alpha',
      'alpha*',
      'x" )--',
    ]) {
      const res = await get(ctx, `/api/search?q=${encodeURIComponent(q)}`);
      expect(res.status, q).toBe(200);
    }
    for (const q of ['alph', 'alpha bet', 'ALPHA, Beta!']) {
      const { items } = await json(await get(ctx, `/api/search?q=${encodeURIComponent(q)}`));
      expect(items[0].video.id, q).toBe(hit.videoId);
      expect(items[0].snippet).toContain('alpha beta gamma');
    }
  });

  it('falls back to full-text results when embedding fails', async () => {
    const failing: Ai = {
      transcribe: (audio, startMs) => ai.transcribe(audio, startMs),
      analyze: (input) => ai.analyze(input),
      embed: () => Promise.reject(new Error('ai down')),
    };
    clock.t = START;
    const search = new MemorySearchIndex();
    const deps = testDeps({ search, clock, ai: failing });
    const app = testApp(deps);
    const member = await signedIn(deps, 'member');
    const admin = await signedIn(deps, 'admin');
    const ctx = { app, deps, search, admin, member } as Ctx;
    const hit = await seedVideo(ctx, { chunks: [{ text: 'resilient lexical match' }] });
    const res = await get(ctx, '/api/search?q=resilient');
    expect(res.status).toBe(200);
    expect((await json(res)).items.map((i: { video: { id: string } }) => i.video.id)).toEqual([
      hit.videoId,
    ]);
  });

  it('limits the number of videos and validates q and limit', async () => {
    const ctx = await setup();
    for (let i = 0; i < 4; i++) {
      await seedVideo(ctx, { title: `V${i}`, chunks: [{ text: `common words number ${i}` }] });
    }
    expect((await json(await get(ctx, '/api/search?q=common&limit=2'))).items).toHaveLength(2);
    expect((await json(await get(ctx, '/api/search?q=common'))).items).toHaveLength(4);
    for (const query of [
      '',
      'q=',
      `q=${'x'.repeat(201)}`,
      'q=a&limit=0',
      'q=a&limit=51',
      'q=%20%20',
    ]) {
      expect((await get(ctx, `/api/search?${query}`)).status, query).toBe(400);
    }
    expect((await get(ctx, `/api/search?q=${'x'.repeat(200)}`)).status).toBe(200);
  });

  it('uses null for the time of a chunk without one (the summary)', async () => {
    const ctx = await setup();
    await seedVideo(ctx, {
      chunks: [
        { kind: 'summary', startMs: null, text: 'A short summary about quarterly planning.' },
      ],
    });
    const { items } = await json(await get(ctx, '/api/search?q=quarterly'));
    expect(items[0].ms).toBeNull();
  });
});

// ------------------------------------------------------------------ playback

const grantFor = async (ctx: Ctx, videoId: string, body?: unknown) => {
  const res = await call(ctx.app, 'POST', `/api/videos/${videoId}/playback-grant`, {
    cookie: ctx.member.cookie,
    ...(body === undefined ? {} : { json: body }),
  });
  return { res, body: await json(res) };
};

/** A request without any cookie: play routes authenticate by grant alone. */
const play = (ctx: Ctx, path: string, headers: Record<string, string> = {}) =>
  ctx.app.request(`${ORIGIN}${path}`, { headers });

describe('POST /api/videos/:id/playback-grant', () => {
  it('issues a grant for the published version with the configured TTL', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { res, body } = await grantFor(ctx, v.videoId);
    expect(res.status).toBe(200);
    expect(body.exp).toBe(START + 300_000);
    expect(body.now).toBe(START);
    expect(body.base).toBe(`/api/play/${body.grant}/`);
    const claims = await verifyGrant(body.grant, SECRET, START);
    expect(claims).toEqual({
      sub: `user:${ctx.member.user.id}`,
      videoId: v.videoId,
      versionId: v.versionId,
      exp: START + 300_000,
    });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('gives native HLS players the video duration plus 30 minutes', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { durationMs: 600_500 });
    const { body } = await grantFor(ctx, v.videoId, { native: true });
    expect(body.exp).toBe(START + (601 + 1800) * 1000);
    const { body: plain } = await grantFor(ctx, v.videoId, { native: false });
    expect(plain.exp).toBe(START + 300_000);
  });

  it('caps a native-HLS grant at 4 hours, whatever the video length', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { durationMs: 10 * 3_600_000 });
    const { body } = await grantFor(ctx, v.videoId, { native: true });
    expect(body.exp).toBe(START + 4 * 3600 * 1000);
  });

  it('is 404 for unpublished and unknown videos, 400 for a bad body, 403 without the CSRF header', async () => {
    const ctx = await setup();
    const review = await seedVideo(ctx, { status: 'needs_review' });
    const archived = await seedVideo(ctx, { status: 'archived' });
    for (const id of [review.videoId, archived.videoId, newId(START), 'nope']) {
      expect((await grantFor(ctx, id)).res.status, id).toBe(404);
    }
    const v = await seedVideo(ctx);
    expect((await grantFor(ctx, v.videoId, { native: 'yes' })).res.status).toBe(400);
    const noCsrf = await ctx.app.request(`${ORIGIN}/api/videos/${v.videoId}/playback-grant`, {
      method: 'POST',
      headers: { Cookie: ctx.member.cookie },
    });
    expect(noCsrf.status).toBe(403);
  });
});

describe('HLS manifests', () => {
  it('serves the master playlist through the Worker with every URI rewritten', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    const res = await play(ctx, `/api/play/${body.grant}/master.m3u8`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const text = await textOf(res);
    expect(text).toContain(`\n/api/play/${body.grant}/720p/index.m3u8\n`);
    expect(text).toContain(`\n/api/play/${body.grant}/480p/index.m3u8\n`);
    expect(text).toContain('#EXT-X-STREAM-INF:BANDWIDTH=2800000');
    expect(text).not.toMatch(/^720p|^480p|videos\/|https?:/m);
  });

  it('serves a rendition playlist with segment URLs under the same grant', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    const res = await play(ctx, `/api/play/${body.grant}/720p/index.m3u8`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const text = await textOf(res);
    expect(text).toContain(`\n/api/play/${body.grant}/720p/seg_00000.ts\n`);
    expect(text).toContain(`\n/api/play/${body.grant}/720p/seg_00001.ts\n`);
    expect(text).toContain('#EXTINF:6.000,');
  });

  it('is 403 for a tampered, truncated, foreign or expired grant on every play route', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    const [payload = '', sig = ''] = (body.grant as string).split('.');
    const other = await seedVideo(ctx, { title: 'Other' });
    const forgedPayload = Buffer.from(
      JSON.stringify({ ...(await verifyGrant(body.grant, SECRET, START)), videoId: other.videoId }),
    ).toString('base64url');
    const wrongSecret = await signGrant(
      {
        sub: `user:${ctx.member.user.id}`,
        videoId: v.videoId,
        versionId: v.versionId,
        exp: START + 60_000,
      },
      'another-secret-0123456789abcdef0123456789',
    );
    const bad = [
      `${payload}.${sig.slice(0, -3)}AAA`,
      `${forgedPayload}.${sig}`,
      payload,
      'garbage',
      wrongSecret,
    ];
    const paths = ['master.m3u8', '720p/index.m3u8', '720p/seg_00000.ts'];
    for (const grant of bad) {
      for (const path of paths) {
        expect((await play(ctx, `/api/play/${grant}/${path}`)).status, `${grant} ${path}`).toBe(
          403,
        );
      }
    }

    clock.t = START + 300_000; // exactly at exp
    for (const path of paths) {
      expect((await play(ctx, `/api/play/${body.grant}/${path}`)).status, path).toBe(403);
    }
  });

  it('is 403 once the video is no longer published or the published version changed', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    const url = `/api/play/${body.grant}/master.m3u8`;
    expect((await play(ctx, url)).status).toBe(200);

    const next = await seedReplacementVersion(ctx, v.videoId, []);
    await env.DB.prepare('UPDATE videos SET published_version_id = ? WHERE id = ?')
      .bind(next, v.videoId)
      .run();
    expect((await play(ctx, url)).status).toBe(403);

    await env.DB.prepare('UPDATE videos SET published_version_id = ? WHERE id = ?')
      .bind(v.versionId, v.videoId)
      .run();
    expect((await play(ctx, url)).status).toBe(200);
    await env.DB.prepare(`UPDATE videos SET status = 'archived' WHERE id = ?`)
      .bind(v.videoId)
      .run();
    expect((await play(ctx, url)).status).toBe(403);
    expect((await play(ctx, `/api/play/${body.grant}/720p/index.m3u8`)).status).toBe(403);
  });

  it('disabling the user closes the manifest and the segment', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    const master = `/api/play/${body.grant}/master.m3u8`;
    const segment = `/api/play/${body.grant}/720p/seg_00000.ts`;
    expect((await play(ctx, master)).status).toBe(200);
    expect((await play(ctx, segment)).status).toBe(200);
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(START, ctx.member.user.id)
      .run();
    expect((await play(ctx, master)).status).toBe(403);
    expect((await play(ctx, segment)).status).toBe(403);
  });

  it('characterization: a viewer grant with no screening is refused', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const grant = await signGrant(
      {
        sub: `viewer:${newId(START)}`,
        videoId: v.videoId,
        versionId: v.versionId,
        exp: START + 60_000,
      },
      SECRET,
    );
    expect((await play(ctx, `/api/play/${grant}/master.m3u8`)).status).toBe(403);
  });

  it('is 403 once the user is disabled or deleted', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    const url = `/api/play/${body.grant}/master.m3u8`;
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(START, ctx.member.user.id)
      .run();
    expect((await play(ctx, url)).status).toBe(403);
  });

  it('refuses viewer grants until Screenings check them (fail closed)', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const grant = await signGrant(
      {
        sub: `viewer:${newId(START)}`,
        videoId: v.videoId,
        versionId: v.versionId,
        shareId: newId(START),
        exp: START + 60_000,
      },
      SECRET,
    );
    expect((await play(ctx, `/api/play/${grant}/master.m3u8`)).status).toBe(403);
  });

  it('is 404 when the manifest object is missing, 400 for a malformed rendition', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    expect((await play(ctx, `/api/play/${body.grant}/360p/index.m3u8`)).status).toBe(404);
    for (const r of ['abc', '72p', '12345p', '720P', '720p%2F..']) {
      expect((await play(ctx, `/api/play/${body.grant}/${r}/index.m3u8`)).status, r).toBe(400);
    }
    await env.BUCKET.delete(`${v.hlsPrefix}master.m3u8`);
    expect((await play(ctx, `/api/play/${body.grant}/master.m3u8`)).status).toBe(404);
  });

  it('refuses a manifest that points outside the video instead of passing the URI on', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    await env.BUCKET.put(
      `${v.hlsPrefix}master.m3u8`,
      '#EXTM3U\nhttps://storage.example/secret.ts\n',
    );
    const { body } = await grantFor(ctx, v.videoId);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await play(ctx, `/api/play/${body.grant}/master.m3u8`);
    expect(res.status).toBe(400);
    const payload = (await res.json()) as { error?: { code?: string } };
    expect(payload).toMatchObject({ error: { code: 'validation' } });
    expect(JSON.stringify(payload)).not.toContain('storage.example');
    const logged = log.mock.calls.flat().join(' ');
    expect(logged).toContain('unexpected playlist URI');
    expect(logged).not.toContain('storage.example');
  });

  it('refuses a rendition playlist that points outside the video with the same 400', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    await env.BUCKET.put(
      `${v.hlsPrefix}720p/index.m3u8`,
      '#EXTM3U\nhttps://storage.example/secret.ts\n',
    );
    const { body } = await grantFor(ctx, v.videoId);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await play(ctx, `/api/play/${body.grant}/720p/index.m3u8`);
    expect(res.status).toBe(400);
    const payload = (await res.json()) as { error?: { code?: string } };
    expect(payload).toMatchObject({ error: { code: 'validation' } });
    expect(JSON.stringify(payload)).not.toContain('storage.example');
    expect(log.mock.calls.flat().join(' ')).toContain('unexpected playlist URI');
  });

  it('answers without needing a session cookie, and with the security headers', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    const res = await play(ctx, `/api/play/${body.grant}/master.m3u8`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });
});

describe('HLS segments', () => {
  const segment = (grant: string, name = 'seg_00000.ts', rendition = '720p') =>
    `/api/play/${grant}/${rendition}/${name}`;

  it('serves the whole segment with video/mp2t and does not store it', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Alpha' });
    const { body } = await grantFor(ctx, v.videoId);
    const res = await play(ctx, segment(body.grant));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('video/mp2t');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-length')).toBe(String('SEG-Alpha-0123456789'.length));
    expect(await textOf(res)).toBe('SEG-Alpha-0123456789');
  });

  it('supports byte ranges: 206 with Content-Range, open-ended and suffix ranges', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Alpha' }); // "SEG-Alpha-0123456789" = 20 bytes
    const { body } = await grantFor(ctx, v.videoId);
    const ranged = async (range: string) => {
      const res = await play(ctx, segment(body.grant), { Range: range });
      return { res, text: await textOf(res) };
    };

    let r = await ranged('bytes=4-8');
    expect(r.res.status).toBe(206);
    expect(r.res.headers.get('content-range')).toBe('bytes 4-8/20');
    expect(r.res.headers.get('content-length')).toBe('5');
    expect(r.res.headers.get('content-type')).toBe('video/mp2t');
    expect(r.res.headers.get('cache-control')).toBe('private, no-store');
    expect(r.text).toBe('Alpha');

    r = await ranged('bytes=10-');
    expect(r.res.status).toBe(206);
    expect(r.res.headers.get('content-range')).toBe('bytes 10-19/20');
    expect(r.text).toBe('0123456789');

    r = await ranged('bytes=-4');
    expect(r.res.status).toBe(206);
    expect(r.res.headers.get('content-range')).toBe('bytes 16-19/20');
    expect(r.text).toBe('6789');

    r = await ranged('bytes=15-999'); // end past the object is clamped
    expect(r.res.status).toBe(206);
    expect(r.res.headers.get('content-range')).toBe('bytes 15-19/20');

    r = await ranged('bytes=-999'); // suffix longer than the object: all of it
    expect(r.res.status).toBe(206);
    expect(r.res.headers.get('content-range')).toBe('bytes 0-19/20');
    expect(r.text).toBe('SEG-Alpha-0123456789');
  });

  it('tells caches not to store a segment, including a byte range', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Alpha' });
    const { body } = await grantFor(ctx, v.videoId);
    const whole = await play(ctx, segment(body.grant));
    expect(whole.status).toBe(200);
    expect(whole.headers.get('cache-control')).toBe('private, no-store');
    const partial = await play(ctx, segment(body.grant), { Range: 'bytes=0-3' });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('cache-control')).toBe('private, no-store');
  });

  it('answers 416 with the object size when the range cannot be satisfied', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Alpha' });
    const { body } = await grantFor(ctx, v.videoId);
    for (const range of ['bytes=20-', 'bytes=50-60', 'bytes=-0']) {
      const res = await play(ctx, segment(body.grant), { Range: range });
      expect(res.status, range).toBe(416);
      expect(res.headers.get('content-range'), range).toBe('bytes */20');
      // An error answer is never cached, whatever the segment's own caching.
      expect(res.headers.get('cache-control'), range).toBe('no-store');
    }
  });

  it('reads the range unit case-insensitively (RFC 9110: "Bytes=" is a byte range too)', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Alpha' });
    const { body } = await grantFor(ctx, v.videoId);
    const res = await play(ctx, segment(body.grant), { Range: 'Bytes=4-8' });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 4-8/20');
    expect(await textOf(res)).toBe('Alpha');
  });

  it('ignores a range it cannot parse, or several ranges, and serves the whole segment', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Alpha' });
    const { body } = await grantFor(ctx, v.videoId);
    for (const range of [
      'bytes=a-b',
      'items=0-3',
      'bytes=5-2',
      'bytes=0-1,4-5',
      'bytes=',
      'bytes=1-2-3',
    ]) {
      const res = await play(ctx, segment(body.grant), { Range: range });
      expect(res.status, range).toBe(200);
      expect(await textOf(res)).toBe('SEG-Alpha-0123456789');
    }
  });

  it('rejects anything but seg_NNNNN.ts with 400, traversal included', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    for (const name of [
      '..%2Fseg_00000.ts',
      '..%2F..%2Fsource%2Fa.mp4',
      '%2e%2e%2fseg_00000.ts',
      'seg_0000.ts',
      'seg_000000.ts',
      'seg_00000.mp4',
      'seg_00000.ts%00',
      'SEG_00000.ts',
      'seg_00000.ts.',
      'seg_00000.tsx',
      '720p%2Fseg_00000.ts',
      '..%5Cseg_00000.ts',
    ]) {
      const res = await play(ctx, segment(body.grant, name));
      expect(res.status, name).toBe(400);
    }
    for (const rendition of ['abc', '72p', '720p%2F..', '..', '%2E%2E']) {
      const res = await play(ctx, segment(body.grant, 'seg_00000.ts', rendition));
      expect([400, 404], rendition).toContain(res.status);
      expect(await textOf(res)).not.toContain('SEG-');
    }
  });

  it('is 404 for a segment that does not exist', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { body } = await grantFor(ctx, v.videoId);
    expect((await play(ctx, segment(body.grant, 'seg_00099.ts'))).status).toBe(404);
    expect((await play(ctx, segment(body.grant, 'seg_00000.ts', '360p'))).status).toBe(404);
  });

  it("never serves another video's segment: the key comes from the grant, not the URL", async () => {
    const ctx = await setup();
    const a = await seedVideo(ctx, { title: 'Alpha' });
    const b = await seedVideo(ctx, { title: 'Bravo' });
    const grantA = (await grantFor(ctx, a.videoId)).body.grant as string;
    const grantB = (await grantFor(ctx, b.videoId)).body.grant as string;
    expect(await textOf(await play(ctx, segment(grantA)))).toBe('SEG-Alpha-0123456789');
    expect(await textOf(await play(ctx, segment(grantB)))).toBe('SEG-Bravo-0123456789');

    // Swap the video in A's grant for B's: the signature no longer matches.
    const [payload = '', sig = ''] = grantA.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<
      string,
      unknown
    >;
    const swapped = Buffer.from(
      JSON.stringify({ ...claims, videoId: b.videoId, versionId: b.versionId }),
    ).toString('base64url');
    expect((await play(ctx, segment(`${swapped}.${sig}`))).status).toBe(403);
    // And no URL form reaches B's prefix with A's grant.
    for (const name of [
      `..%2F..%2F..%2F${b.videoId}%2Fseg_00000.ts`,
      `${b.videoId}%2F720p%2Fseg_00000.ts`,
    ]) {
      expect((await play(ctx, segment(grantA, name))).status, name).toBe(400);
    }
  });

  it('refuses a segment once the video is archived, and after the grant expires', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Alpha' });
    const { body } = await grantFor(ctx, v.videoId);
    expect((await play(ctx, segment(body.grant))).status).toBe(200);
    await env.DB.prepare(`UPDATE videos SET status = 'archived' WHERE id = ?`)
      .bind(v.videoId)
      .run();
    expect((await play(ctx, segment(body.grant))).status).toBe(403);
    clock.t = START + 301_000;
    expect((await play(ctx, segment(body.grant))).status).toBe(403);
  });
});

describe('GET /api/videos/cards', () => {
  async function bidOnly(ctx: Ctx) {
    const bidder = await signedIn(ctx.deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(bidder.user.id).run();
    await env.DB.prepare('INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)')
      .bind(bidder.user.id, ROLE_IDS.bidManager, START)
      .run();
    return bidder;
  }

  it('returns published cards without transcripts and matches per-id access', async () => {
    const ctx = await setup();
    const older = await seedVideo(ctx, {
      title: 'Synthetic older',
      publishedAt: START,
      transcript: [{ startMs: 0, endMs: 1000, text: 'synthetic transcript line' }],
    });
    const newer = await seedVideo(ctx, {
      title: 'Synthetic newer',
      publishedAt: START + 5_000,
      summary: 'synthetic summary that cards must not carry',
    });
    const hidden = await seedVideo(ctx, { title: 'Synthetic hidden', status: 'needs_review' });
    const bidder = await bidOnly(ctx);

    const detailRes = await get(ctx, `/api/videos/${older.videoId}`);
    const detailDenied = await get(ctx, `/api/videos/${older.videoId}`, bidder);
    const detailAnon = await get(ctx, `/api/videos/${older.videoId}`, null);
    const ids = [newer.videoId, older.videoId, hidden.videoId, newId(START)].join(',');
    const batchRes = await get(ctx, `/api/videos/cards?ids=${ids}`);
    const batchDenied = await get(ctx, `/api/videos/cards?ids=${older.videoId}`, bidder);
    const batchAnon = await get(ctx, `/api/videos/cards?ids=${older.videoId}`, null);

    expect(detailAnon.status).toBe(401);
    expect(batchAnon.status).toBe(detailAnon.status);
    expect(detailDenied.status).toBe(403);
    expect(batchDenied.status).toBe(detailDenied.status);
    expect((await json(batchDenied)).error.code).toBe((await json(detailDenied)).error.code);

    expect(detailRes.status).toBe(200);
    expect(batchRes.status).toBe(200);
    expect(batchRes.headers.get('cache-control')).toBe('no-store');
    const detail = await json(detailRes);
    const batch = await json(batchRes);
    expect(batch.items.map((item: { id: string }) => item.id)).toEqual([
      newer.videoId,
      older.videoId,
    ]);
    expect(batch.items[1]).toEqual({
      id: detail.id,
      title: detail.title,
      section: detail.section,
      posterUrl: detail.posterUrl,
      durationMs: detail.durationMs,
      serviceLine: detail.serviceLine,
      offer: detail.offer,
      language: detail.language,
      customers: detail.customers,
      ownerName: detail.ownerName,
      publishedAt: detail.publishedAt,
    });
    expect(detail.transcript).toEqual([
      { startMs: 0, endMs: 1000, text: 'synthetic transcript line' },
    ]);
    expect(JSON.stringify(batch)).not.toContain('synthetic transcript line');
    expect(JSON.stringify(batch)).not.toContain('synthetic summary');
    expect(JSON.stringify(batch)).not.toContain('Synthetic hidden');
  });

  it('rejects more than 20 ids and an id that is not a ULID', async () => {
    const ctx = await setup();
    const tooMany = Array.from({ length: 21 }, () => newId(START)).join(',');
    expect((await get(ctx, `/api/videos/cards?ids=${tooMany}`)).status).toBe(400);
    expect((await get(ctx, '/api/videos/cards?ids=not-a-ulid')).status).toBe(400);
    expect((await get(ctx, '/api/videos/cards')).status).toBe(400);
  });
});

describe('GET /api/library/rails', () => {
  async function bidOnly(ctx: Ctx) {
    const bidder = await signedIn(ctx.deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(bidder.user.id).run();
    await env.DB.prepare('INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)')
      .bind(bidder.user.id, ROLE_IDS.bidManager, START)
      .run();
    return bidder;
  }

  it('returns every home rail in one payload with the same access as the library list', async () => {
    const ctx = await setup();
    const anonymised = await seedVideo(ctx, {
      title: 'Synthetic anonymised',
      section: 'anonymised',
      publishedAt: START + 2_000,
      serviceLineId: SERVICE_LINE,
      transcript: [{ startMs: 0, endMs: 500, text: 'synthetic rail transcript' }],
    });
    const customer = await seedVideo(ctx, {
      title: 'Synthetic customer',
      section: 'customers',
      publishedAt: START + 1_000,
      serviceLineId: null,
    });
    await seedVideo(ctx, {
      title: 'Synthetic draft',
      status: 'needs_review',
      serviceLineId: SERVICE_LINE,
    });
    const bidder = await bidOnly(ctx);

    const listAnon = await get(ctx, '/api/library', null);
    const railsAnon = await get(ctx, '/api/library/rails', null);
    const listDenied = await get(ctx, '/api/library', bidder);
    const railsDenied = await get(ctx, '/api/library/rails', bidder);
    expect(listAnon.status).toBe(401);
    expect(railsAnon.status).toBe(listAnon.status);
    expect(listDenied.status).toBe(403);
    expect(railsDenied.status).toBe(listDenied.status);

    const res = await get(ctx, '/api/library/rails');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await json(res);
    expect(body.latest.map((item: { title: string }) => item.title)).toEqual([
      'Synthetic anonymised',
      'Synthetic customer',
    ]);
    expect(body.customers.map((item: { id: string }) => item.id)).toEqual([customer.videoId]);
    expect(body.anonymised.map((item: { id: string }) => item.id)).toEqual([anonymised.videoId]);
    const line = body.serviceLines.find((rail: { id: string }) => rail.id === SERVICE_LINE);
    expect(line).toMatchObject({ id: SERVICE_LINE, name: 'Data & AI' });
    expect(line.items.map((item: { id: string }) => item.id)).toEqual([anonymised.videoId]);
    expect(body.serviceLines.every((rail: { items: unknown[] }) => rail.items.length > 0)).toBe(
      true,
    );
    expect(JSON.stringify(body)).not.toContain('synthetic rail transcript');
    expect(JSON.stringify(body)).not.toContain('Synthetic draft');
  });
});
