import { AppError, assertCan, PatchAnalysisBody } from '@vision/core';
import { adminVideos, videos } from '@vision/db';
import { Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson } from '../validate.js';

/** An admin's corrections to what the AI wrote for a version (summary and chapters). */
export function adminAnalysisRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, ai, search } = deps;

  app.patch('/api/admin/versions/:versionId/analysis', async (c) => {
    assertCan(currentUser(c), 'video.write');
    const found = await adminVideos.findVersionWithVideo(db, idParam(c, 'versionId'));
    if (!found || found.videoStatus === 'deleted') throw new AppError('not_found', 'Not found');
    const { version } = found;
    const video = await videos.findById(db, version.videoId);
    // What is live is not edited in place, like its detections.
    if (video?.publishedVersionId === version.id) {
      throw new AppError(
        'conflict',
        "The published version cannot be edited; upload a new version to change a live video's summary",
      );
    }
    const body = await parseJson(c, PatchAnalysisBody);
    if (body.chapters && version.durationMs !== null) {
      const length = version.durationMs;
      const late = body.chapters.findIndex((ch) => ch.startMs > length);
      if (late >= 0) {
        const ch = body.chapters[late];
        throw new AppError(
          'validation',
          `Chapter ${late + 1} (${ch?.title ?? ''}) starts after the end of the video`,
        );
      }
    }
    const summary = body.summary === undefined ? undefined : (body.summary?.trim() ?? null);

    const at = clock.now();
    const saved = await adminVideos.updateAnalysis(
      db,
      {
        videoId: version.videoId,
        versionId: version.id,
        ...(summary === undefined ? {} : { summary }),
        ...(body.chapters
          ? { chapters: [...body.chapters].sort((a, b) => a.startMs - b.startMs) }
          : {}),
      },
      auditFor(deps, c, {
        action: 'version.analysis_update',
        targetType: 'video_version',
        targetId: version.id,
        metadata: {
          videoId: version.videoId,
          fields: [
            ...(summary === undefined ? [] : ['summary']),
            ...(body.chapters ? ['chapters'] : []),
          ],
        },
        at,
      }),
    );
    if (!saved) throw new AppError('not_found', 'This version has no analysis yet');

    // The vector follows the text. The database is the source of truth, so a failure here is logged, not fatal:
    // keyword search is already right and the vector is replaced the next time the version is processed.
    if (summary !== undefined) {
      const chunkId = `${version.id}:s`;
      try {
        if (summary === null || summary === '') await search.deleteByIds([chunkId]);
        else {
          const [vector] = await ai.embed([summary]);
          if (vector) await search.upsert([{ id: chunkId, videoId: version.videoId, vector }]);
        }
      } catch (err) {
        console.warn('summary vector not updated:', err instanceof Error ? err.name : 'unknown');
      }
    }
    return c.json({ ok: true });
  });

  return app;
}
