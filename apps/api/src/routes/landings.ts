import {
  anonymizePipelineRuns,
  anonymizeReport,
  AppError,
  CreateLandingPackBody,
  hasSection,
  newId,
} from '@vision/core';
import { isUniqueViolation, landings, library, videos } from '@vision/db';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson } from '../validate.js';

/**
 * Staff landing packs. Creating a pack stores the anonymise flag and does not call
 * `runAnonymizePipeline`. `anonymizePipelineRuns` stays where it was.
 */
export function landingRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock } = deps;

  app.use('/api/landings', async (c, next) => {
    const user = currentUser(c);
    if (!hasSection(user.sections, 'studio')) {
      throw new AppError('forbidden', 'Studio access required');
    }
    await next();
  });
  app.use('/api/landings/*', async (c, next) => {
    const user = currentUser(c);
    if (!hasSection(user.sections, 'studio')) {
      throw new AppError('forbidden', 'Studio access required');
    }
    await next();
  });

  app.get('/api/landings', async (c) => {
    const packs = await landings.listPacks(db);
    return c.json({
      landings: packs.map((pack) => ({
        id: pack.id,
        slug: pack.slug,
        status: pack.status,
        videoId: pack.videoId,
        createdAt: pack.createdAt,
        publishedAt: pack.publishedAt,
      })),
    });
  });

  app.get('/api/landings/:id', async (c) => {
    const pack = await landings.findById(db, idParam(c, 'id'));
    if (!pack) throw new AppError('not_found', 'Not found');
    return c.json({
      id: pack.id,
      slug: pack.slug,
      status: pack.status,
      videoId: pack.videoId,
      anonymize: anonymizeReport(pack.anonymize),
      document: pack.document,
      publishedAt: pack.publishedAt,
    });
  });

  app.post('/api/landings', async (c) => {
    const user = currentUser(c);
    const body = await parseJson(c, CreateLandingPackBody);
    const video = await videos.findById(db, body.videoId);
    if (!video || video.status === 'deleted') throw new AppError('not_found', 'Video not found');
    const at = clock.now();
    const id = newId(at);
    const runsBefore = anonymizePipelineRuns();
    try {
      await landings.insertPack(db, {
        id,
        slug: body.slug,
        status: 'draft',
        videoId: body.videoId,
        document: body.document,
        anonymize: body.anonymize,
        createdAt: at,
        updatedAt: at,
        createdBy: user.id,
        publishedAt: null,
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('conflict', 'That address is already in use');
      throw err;
    }
    if (anonymizePipelineRuns() !== runsBefore) {
      throw new Error('anonymize pipeline must not run while a pack is created');
    }
    return c.json(
      {
        id,
        slug: body.slug,
        status: 'draft' as const,
        videoId: body.videoId,
        anonymize: anonymizeReport(body.anonymize),
        document: body.document,
      },
      201,
    );
  });

  app.post('/api/landings/:id/publish', async (c) => {
    const id = idParam(c, 'id');
    const pack = await landings.findById(db, id);
    if (!pack) throw new AppError('not_found', 'Not found');
    const playable = await library.findPublished(db, pack.videoId);
    const prefix = playable
      ? `videos/${playable.video.id}/versions/${playable.version.id}/hls/`
      : null;
    if (!playable?.version.hlsPrefix || playable.version.hlsPrefix !== prefix) {
      throw new AppError('conflict', 'The video is not published');
    }
    const at = clock.now();
    await landings.markPublished(db, id, at);
    return c.json({ id, status: 'published' as const, publishedAt: at });
  });

  app.get('/api/landings/:id/events', async (c) => {
    const id = idParam(c, 'id');
    const pack = await landings.findById(db, id);
    if (!pack) throw new AppError('not_found', 'Not found');
    const events = await landings.listViews(db, id);
    return c.json({ events });
  });

  return app;
}
