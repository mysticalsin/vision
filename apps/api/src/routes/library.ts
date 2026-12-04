import {
  AppError,
  assertCan,
  enforcePlaybackGrantLimit,
  enforceSearchLimit,
  ftsMatchQuery,
  LibraryQuery,
  PlaybackGrantBody,
  VideoCardsQuery,
  rrfMerge,
  SearchQuery,
  nativeGrantTtlSeconds,
  signGrant,
  snippetAround,
  tokenizeQuery,
} from '@vision/core';
import { library, videos } from '@vision/db';
import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { currentUser, requireUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseCursor, parseOptionalJson, parseQuery } from '../validate.js';

/** Candidates each side of the hybrid search contributes before fusion. */
const CANDIDATES = 50;

/**
 * One page of the customer directory. `cursor` is the opaque mark from the previous page.
 * `q` matches the whole directory, not only the page already loaded.
 */
const CustomersQuery = z.object({
  q: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((value) => (value ? value : undefined)),
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(library.CUSTOMER_PAGE_MAX)
    .default(library.CUSTOMER_PAGE_DEFAULT),
});

/** Published library reads need the videos section. A bid-only person is refused before any row is read. */
const requirePublished: MiddlewareHandler<AppEnv> = async (c, next) => {
  assertCan(currentUser(c), 'video.read_published');
  await next();
};
/**
 * Member-facing read API: library, customers, video detail, poster, search and playback grants.
 * Everything here shows published videos only; anything else is a plain 404 (no existence leak).
 */
export function libraryRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, config, storage, ai, search } = deps;

  app.use('/api/library', requireUser);
  app.use('/api/library/*', requireUser);
  app.use('/api/search', requireUser);
  app.use('/api/taxonomy', requireUser);
  app.use('/api/videos/*', requireUser);
  app.use('/api/library', requirePublished);
  app.use('/api/library/*', requirePublished);
  app.use('/api/search', requirePublished);
  app.use('/api/taxonomy', requirePublished);
  app.use('/api/videos/*', requirePublished);

  app.get('/api/library', async (c) => {
    const q = parseQuery(c, LibraryQuery);
    const cursor = parseCursor(q.cursor);
    const page = await videos.listPublished(
      db,
      {
        scope: { kind: 'library' },
        limit: q.limit,
        ...(q.section ? { section: q.section } : {}),
        ...(q.serviceLine ? { serviceLineId: q.serviceLine } : {}),
        ...(q.offer ? { offerId: q.offer } : {}),
        ...(q.useCase ? { useCaseId: q.useCase } : {}),
        ...(q.customer ? { customerId: q.customer } : {}),
        ...(q.owner ? { ownerUserId: q.owner } : {}),
        ...(q.language ? { language: q.language } : {}),
      },
      cursor ? { publishedAt: cursor.at, id: cursor.id } : undefined,
    );
    return c.json({
      items: await library.cardsFor(db, page.items),
      nextCursor: page.nextCursor ? `${page.nextCursor.publishedAt}:${page.nextCursor.id}` : null,
    });
  });

  app.get('/api/library/customers', async (c) => {
    // Customers have no tenant id. A reader in the videos section sees names on published
    // videos only. Personal to that reader: do not let a shared cache store it.
    c.header('Cache-Control', 'private, no-store');
    const q = parseQuery(c, CustomersQuery);
    const cursor = q.cursor ? library.decodeCustomerCursor(q.cursor) : undefined;
    if (q.cursor && !cursor) {
      throw new AppError('validation', 'Invalid query', {
        issues: [{ path: 'cursor', message: 'Invalid cursor' }],
      });
    }
    if (cursor && cursor.q !== (q.q ?? '')) {
      throw new AppError('validation', 'Invalid query', {
        issues: [{ path: 'cursor', message: 'Cursor does not match this search' }],
      });
    }
    const page = await library.customersWithCounts(db, {
      limit: q.limit,
      ...(q.q ? { q: q.q } : {}),
      ...(cursor ? { cursor } : {}),
    });
    return c.json({
      items: page.items,
      nextCursor: page.nextCursor ? library.encodeCustomerCursor(page.nextCursor) : null,
      total: page.total,
    });
  });

  /** Every home rail in one payload. Same published-only cards as `GET /api/library`. */
  app.get('/api/library/rails', async (c) => {
    const railLimit = 12;
    const options = await library.filterOptions(db);
    const scope = { kind: 'library' } as const;
    const [latest, customers, anonymised, ...lines] = await Promise.all([
      videos.listPublished(db, { scope, limit: railLimit + 1 }),
      videos.listPublished(db, { scope, section: 'customers', limit: railLimit }),
      videos.listPublished(db, { scope, section: 'anonymised', limit: railLimit }),
      ...options.serviceLines.map((term) =>
        videos.listPublished(db, { scope, serviceLineId: term.id, limit: railLimit }),
      ),
    ]);
    const rows = [
      ...latest.items,
      ...customers.items,
      ...anonymised.items,
      ...lines.flatMap((page) => page.items),
    ];
    const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
    const cards = await library.cardsFor(db, unique);
    const byId = new Map(cards.map((card) => [card.id, card]));
    const asCards = (items: { id: string }[]) =>
      items.flatMap((item) => {
        const card = byId.get(item.id);
        return card ? [card] : [];
      });
    return c.json({
      latest: asCards(latest.items),
      serviceLines: options.serviceLines.flatMap((term, index) => {
        const items = asCards(lines[index]?.items ?? []);
        return items.length === 0 ? [] : [{ id: term.id, name: term.name, items }];
      }),
      customers: asCards(customers.items),
      anonymised: asCards(anonymised.items),
    });
  });

  /** The choices the library filters offer (members cannot read the admin taxonomy lists). */
  app.get('/api/taxonomy', async (c) => c.json(await library.filterOptions(db)));

  /** Published cards for a share, in request order, without transcript or summary. */
  app.get('/api/videos/cards', async (c) => {
    const { ids } = parseQuery(c, VideoCardsQuery);
    const found = await library.publishedByIds(db, ids);
    const order = new Map(ids.map((id, index) => [id, index]));
    found.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    return c.json({ items: await library.cardsFor(db, found) });
  });

  app.get('/api/videos/:id', async (c) => {
    const found = await library.findPublished(db, idParam(c, 'id'));
    if (!found) throw new AppError('not_found', 'Video not found');
    const [[card], detail] = await Promise.all([
      library.cardsFor(db, [found.video]),
      library.publishedDetail(db, found.video),
    ]);
    return c.json({
      ...card,
      description: found.video.description,
      summary: detail.analysis?.summary ?? null,
      chapters: detail.analysis?.chapters ?? [],
      transcript: detail.analysis?.transcript ?? [],
      useCases: detail.useCases,
    });
  });

  app.get('/api/videos/:id/poster', async (c) => {
    const found = await library.findPublished(db, idParam(c, 'id'));
    const key = found?.version.posterKey;
    const poster = key ? await storage.get(key) : null;
    if (!poster) throw new AppError('not_found', 'Poster not found');
    return new Response(poster.body, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Length': String(poster.size),
        'Cache-Control': 'private, max-age=300',
      },
    });
  });

  app.post('/api/videos/:id/playback-grant', async (c) => {
    const user = currentUser(c);
    await enforcePlaybackGrantLimit(deps.rateLimiter, `user:${user.id}`);
    const found = await library.findPublished(db, idParam(c, 'id'));
    if (!found?.version.hlsPrefix) throw new AppError('not_found', 'Video not found');
    const body = await parseOptionalJson(c, PlaybackGrantBody);

    const ttlSeconds = body.native
      ? nativeGrantTtlSeconds(found.version.durationMs)
      : config.playbackGrantTtlSeconds;
    const exp = clock.now() + ttlSeconds * 1000;
    const grant = await signGrant(
      {
        sub: `user:${user.id}`,
        videoId: found.video.id,
        versionId: found.version.id,
        exp,
      },
      config.secrets.playbackSecret,
    );
    c.header('Cache-Control', 'private, no-store');
    // `now` lets the player schedule its refresh from the server's clock, not the device's.
    return c.json({ grant, exp, now: clock.now(), base: `/api/play/${grant}/` });
  });

  app.get('/api/search', async (c) => {
    await enforceSearchLimit(deps.rateLimiter, currentUser(c).id);
    const { q, limit } = parseQuery(c, SearchQuery);
    const terms = tokenizeQuery(q);
    // A query with no word has no full-text match. Do not ask the vector index either:
    // the nearest stored chunk would be returned for "..." or punctuation alone.
    if (terms.length === 0) return c.json({ items: [] });
    const match = ftsMatchQuery(q);

    const lexical = match ? library.ftsChunkIds(db, match, CANDIDATES) : Promise.resolve([]);
    const semantic = (async () => {
      try {
        const [vector] = await ai.embed([q]);
        if (!vector) return [];
        return (await search.query(vector, CANDIDATES)).map((hit) => hit.id);
      } catch (err) {
        // Search stays useful on the full-text side alone if embedding or the vector index is down.
        console.error('search: semantic side failed', err instanceof Error ? err.message : 'error');
        return [];
      }
    })();
    const [ftsIds, vectorIds] = await Promise.all([lexical, semantic]);

    // Fuse first, then keep only what is visible: vectors outlive their chunks (Vectorize applies deletes late),
    // and a published video may have a replacement version in review whose chunks must stay hidden.
    const merged = rrfMerge([ftsIds, vectorIds]);
    const live = new Map(
      (
        await library.liveChunks(
          db,
          merged.map((m) => m.id),
        )
      ).map((chunk) => [chunk.id, chunk]),
    );

    const fromFts = new Set(ftsIds);
    const best: { chunk: library.LiveChunk; score: number; snippet: string }[] = [];
    const seen = new Set<string>();
    for (const { id, score } of merged) {
      const chunk = live.get(id);
      if (!chunk || seen.has(chunk.videoId)) continue;
      seen.add(chunk.videoId);
      best.push({
        chunk,
        score,
        snippet: snippetAround(chunk.text, fromFts.has(id) ? terms : []),
      });
      if (best.length === limit) break;
    }

    const cards = new Map(
      (await library.cardsFor(db, await library.publishedByIds(db, [...seen]))).map((card) => [
        card.id,
        card,
      ]),
    );
    return c.json({
      items: best.flatMap(({ chunk, score, snippet }) => {
        const video = cards.get(chunk.videoId);
        return video ? [{ video, snippet, ms: chunk.startMs, kind: chunk.kind, score }] : [];
      }),
    });
  });

  return app;
}
