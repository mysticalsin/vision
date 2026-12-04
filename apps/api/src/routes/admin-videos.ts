import {
  AdminVideoListQuery,
  PageQuery,
  AppError,
  assertCan,
  canPublish,
  DeleteVideoBody,
  PatchVideoBody,
  PublishVideoBody,
  USE_CASE_SAVE_CONFLICT,
  PutVideoRightsBody,
  processingInstanceId,
  resolveRightsGate,
  rightsVerdict,
  ROOM_SETTING_KEYS,
  type Action,
} from '@vision/core';
import {
  adminAnalytics,
  adminVideos,
  detectionsRepo,
  rooms,
  schema,
  settingsRepo,
  users,
  catalog,
  uploadAborts,
  versions,
  videos,
} from '@vision/db';
import { and, desc, eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { cursorOf, idParam, parseCursor, parseJson, parseQuery } from '../validate.js';

/** Admin video management: list, edit, publish, archive, delete, versions, reprocess. */
export function adminVideoRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, storage, workflow, search } = deps;

  /** Ids saved with the tombstone, so a retry can finish the index after the chunk rows are gone. */
  async function vectorIdsFromDeleteAudit(videoId: string): Promise<string[]> {
    const [row] = await db
      .select({ metadata: schema.auditLog.metadata })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, 'video.delete'), eq(schema.auditLog.targetId, videoId)))
      .orderBy(desc(schema.auditLog.createdAt))
      .limit(1);
    const ids = row?.metadata?.['vectorIds'];
    if (!Array.isArray(ids)) return [];
    return ids.filter((id): id is string => typeof id === 'string');
  }

  const actor = (c: Context<AppEnv>, action: Action) => {
    const user = currentUser(c);
    assertCan(user, action);
    return user;
  };

  /** A video that exists and is not a tombstone. */
  async function liveVideo(c: Context<AppEnv>) {
    const video = await videos.findById(db, idParam(c, 'id'));
    if (!video || video.status === 'deleted') throw new AppError('not_found', 'Video not found');
    return video;
  }

  app.get('/api/admin/videos', async (c) => {
    actor(c, 'video.read_unpublished');
    const q = parseQuery(c, AdminVideoListQuery);
    const cursor = parseCursor(q.cursor);
    const page = await adminVideos.list(db, {
      limit: q.limit,
      ...(q.status ? { status: q.status } : {}),
      ...(q.versionStatus ? { versionStatus: q.versionStatus } : {}),
      ...(q.section ? { section: q.section } : {}),
      ...(q.q ? { q: q.q } : {}),
      ...(cursor ? { cursor } : {}),
    });
    return c.json({ items: page.items, nextCursor: cursorOf(page.nextCursor) });
  });

  /** One page of versions waiting for review, oldest first. */
  app.get('/api/admin/review-queue', async (c) => {
    actor(c, 'video.read_unpublished');
    const q = parseQuery(c, PageQuery);
    const cursor = parseCursor(q.cursor);
    const page = await adminVideos.reviewQueue(db, {
      limit: q.limit,
      ...(cursor ? { cursor } : {}),
    });
    return c.json({
      items: page.items.map(({ hasPoster, pending, total, ...r }) => ({
        ...r,
        detections: { pending, total },
        posterUrl: hasPoster ? `/api/admin/versions/${r.versionId}/poster` : null,
      })),
      nextCursor: cursorOf(page.nextCursor),
    });
  });

  /** The dashboard: counts by the latest version's state, live screenings, and the ten latest audit entries. */
  app.get('/api/admin/summary', async (c) => {
    actor(c, 'video.read_unpublished');
    const [counts, recentActivity] = await Promise.all([
      adminVideos.summaryCounts(db, clock.now()),
      adminVideos.recentActivity(db, 10),
    ]);
    return c.json({ counts, recentActivity });
  });

  app.get('/api/admin/videos/:id', async (c) => {
    actor(c, 'video.read_unpublished');
    const video = await liveVideo(c);
    const [versionList, customerIds, useCaseIds, sources, engagement] = await Promise.all([
      adminVideos.listVersions(db, video.id),
      adminVideos.customerIdsOf(db, video.id),
      adminVideos.useCaseIdsOf(db, video.id),
      adminVideos.sourcesOf(db, video.id),
      adminAnalytics.videoEngagement(db, video.id),
    ]);
    // The video row has no failed status. A failed version leaves the row at processing, and a
    // new cut of a published video leaves the row published. The page badge reads this version.
    const current = versionList.find((v) => v.id === video.currentVersionId);
    return c.json({
      video: {
        ...video,
        currentVersion: current
          ? { number: current.number, status: current.status, error: current.error }
          : null,
      },
      versions: versionList,
      customerIds,
      useCaseIds,
      sources,
      engagement,
    });
  });

  // ------------------------------------------------------------ rights and freshness

  async function rightsView(videoId: string) {
    const [row, gateValue] = await Promise.all([
      rooms.rightsOf(db, videoId),
      settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate),
    ]);
    const gate = resolveRightsGate(gateValue);
    return {
      rights: row,
      gate,
      verdict: rightsVerdict(row ? rooms.factsOf(row) : null, gate, clock.now()),
    };
  }

  /** The story's recorded rights (null = never reviewed) and what that means for a new screening today. */
  app.get('/api/admin/videos/:id/rights', async (c) => {
    actor(c, 'video.read_unpublished');
    const video = await liveVideo(c);
    return c.json(await rightsView(video.id));
  });

  /** Replaces the record. Only what the owner states is stored: nothing is inferred from the video or its tags. */
  app.put('/api/admin/videos/:id/rights', async (c) => {
    const user = actor(c, 'video.write');
    const video = await liveVideo(c);
    const body = await parseJson(c, PutVideoRightsBody);
    if (body.approvedVersionId !== null) {
      const own = await adminVideos.listVersions(db, video.id);
      if (!own.some((v) => v.id === body.approvedVersionId)) {
        throw new AppError('validation', 'The approved version must be a version of this video');
      }
    }
    const before = await rooms.rightsOf(db, video.id);
    const now = clock.now();
    await rooms.putRights(db, {
      videoId: video.id,
      rights: body,
      by: user.id,
      at: now,
      audit: auditFor(deps, c, {
        action: 'video.rights_update',
        targetType: 'video',
        targetId: video.id,
        metadata: { from: before?.status ?? 'unreviewed', to: body.status },
        at: now,
      }),
    });
    return c.json(await rightsView(video.id));
  });

  app.get('/api/admin/videos/:id/versions', async (c) => {
    actor(c, 'video.read_unpublished');
    const video = await liveVideo(c);
    const items = await adminVideos.listVersions(db, video.id);
    return c.json({
      items: items.map((v) => ({
        ...v,
        isCurrent: v.id === video.currentVersionId,
        isPublished: v.id === video.publishedVersionId,
      })),
    });
  });

  app.patch('/api/admin/videos/:id', async (c) => {
    actor(c, 'video.write');
    const video = await liveVideo(c);
    const body = await parseJson(c, PatchVideoBody);
    const { expectedUpdatedAt, ...editable } = body;
    const changes = Object.fromEntries(
      Object.entries(editable).filter(([, v]) => v !== undefined),
    ) as adminVideos.VideoUpdate;
    if (Object.keys(changes).length === 0) throw new AppError('validation', 'Nothing to change');
    if (changes.useCaseIds !== undefined) {
      if (expectedUpdatedAt === undefined) {
        throw new AppError('validation', 'Send the updatedAt you read with the use cases');
      }
      changes.expectedUpdatedAt = expectedUpdatedAt;
    }

    if (changes.serviceLineId) await requireTerm('service_line', [changes.serviceLineId]);
    if (changes.offerId) await requireTerm('offer', [changes.offerId]);
    if (changes.useCaseIds) {
      changes.useCaseIds = [...new Set(changes.useCaseIds)];
      await requireTerm('use_case', changes.useCaseIds);
    }
    if (changes.ownerUserId) {
      const owner = await users.findById(db, changes.ownerUserId);
      if (!owner || owner.disabledAt !== null) {
        throw new AppError('validation', 'Owner must be an active staff member');
      }
    }

    const at = clock.now();
    const applied = await adminVideos.update(
      db,
      video.id,
      changes,
      at,
      auditFor(deps, c, {
        action: 'video.update',
        targetType: 'video',
        targetId: video.id,
        metadata: {
          fields: Object.keys(changes).filter((key) => key !== 'expectedUpdatedAt'),
        },
        at,
      }),
    );
    if (!applied) throw new AppError('conflict', USE_CASE_SAVE_CONFLICT);
    const updated = await videos.findById(db, video.id);
    return c.json({ video: updated });
  });

  async function requireTerm(kind: 'service_line' | 'offer' | 'use_case', ids: string[]) {
    const ok = await catalog.activeTermIds(db, kind, ids);
    if (ids.some((id) => !ok.has(id))) {
      throw new AppError('validation', `Unknown or inactive ${kind.replace('_', ' ')}`);
    }
  }

  app.post('/api/admin/videos/:id/publish', async (c) => {
    actor(c, 'video.write');
    const video = await liveVideo(c);
    const body = await parseJson(c, PublishVideoBody);
    if (video.status === 'archived') {
      throw new AppError('conflict', 'Unarchive the video before publishing a version');
    }
    const versionId = body.versionId ?? video.currentVersionId;
    if (!versionId) throw new AppError('conflict', 'Video has no version to publish');
    const version = await adminVideos.findVersion(db, video.id, versionId);
    if (!version) throw new AppError('not_found', 'Version not found');

    const detections = await detectionsRepo.listForVersion(db, version.id);
    const decision = {
      section: body.section,
      noCustomerConfirmed: body.noCustomerConfirmed,
    };
    const check = canPublish(version, detections, decision);
    if (!check.ok) {
      throw new AppError('conflict', 'This version cannot be published yet', {
        reasons: check.reasons,
      });
    }

    const at = clock.now();
    const result = await adminVideos.publish(db, {
      video,
      versionId: version.id,
      section: body.section,
      at,
      audit: auditFor(deps, c, {
        action: 'video.publish',
        targetType: 'video',
        targetId: video.id,
        metadata: {
          versionId: version.id,
          versionNumber: version.number,
          section: body.section,
          previousSection: video.section,
          ...(body.section === 'anonymised' ? { noCustomerConfirmed: true } : {}),
        },
        at,
      }),
    });
    // The database re-checks the rules at commit; a detection resolved in between blocks the publish.
    if (!result) {
      throw new AppError('conflict', 'The review changed while publishing; check it and try again');
    }
    return c.json({
      video: await videos.findById(db, video.id),
      flaggedShareIds: result.flaggedShareIds,
    });
  });

  app.post('/api/admin/videos/:id/archive', async (c) => {
    actor(c, 'video.write');
    const video = await liveVideo(c);
    const at = clock.now();
    const ok = await adminVideos.archive(
      db,
      video.id,
      at,
      auditFor(deps, c, { action: 'video.archive', targetType: 'video', targetId: video.id, at }),
    );
    if (!ok) throw new AppError('conflict', 'Only a published video can be archived');
    return c.json({ video: await videos.findById(db, video.id) });
  });

  app.post('/api/admin/videos/:id/unarchive', async (c) => {
    actor(c, 'video.write');
    const video = await liveVideo(c);
    const at = clock.now();
    const ok = await adminVideos.unarchive(
      db,
      video.id,
      at,
      auditFor(deps, c, { action: 'video.unarchive', targetType: 'video', targetId: video.id, at }),
    );
    if (!ok) {
      throw new AppError(
        'conflict',
        'Only an archived video with a published version can be restored',
      );
    }
    return c.json({ video: await videos.findById(db, video.id) });
  });

  app.delete('/api/admin/videos/:id', async (c) => {
    actor(c, 'video.write');
    const videoId = idParam(c, 'id');
    const video = await videos.findById(db, videoId);
    if (!video) throw new AppError('not_found', 'Video not found');

    // A tombstone means an earlier delete may have stopped before the index or storage was cleaned.
    let vectorIds: string[];
    if (video.status !== 'deleted') {
      const body = await parseJson(c, DeleteVideoBody);
      if (body.confirm !== video.title) {
        throw new AppError('validation', 'Type the exact video title to confirm deletion');
      }
      // Tombstone first. Vectorize deletes by id only and the tombstone purges the chunk rows, so the
      // ids ride on the audit row: a failed index call leaves a deleted video that a retry can finish.
      vectorIds = await adminVideos.chunkIdsOf(db, video.id);
      const at = clock.now();
      await adminVideos.tombstone(
        db,
        video.id,
        at,
        auditFor(deps, c, {
          action: 'video.delete',
          targetType: 'video',
          targetId: video.id,
          metadata: { vectorIds },
          at,
        }),
      );
    } else {
      vectorIds = await vectorIdsFromDeleteAudit(video.id);
    }
    if (vectorIds.length > 0) await search.deleteByIds(vectorIds);
    await uploadAborts.forgetByPrefix(db, `videos/${video.id}/`);
    await uploadAborts.forgetByPrefix(db, `sources/${video.id}/`);
    await storage.deletePrefix(`videos/${video.id}/`);
    await storage.deletePrefix(`sources/${video.id}/`);
    return c.json({ id: video.id, status: 'deleted' });
  });

  app.post('/api/admin/videos/:id/versions/:versionId/reprocess', async (c) => {
    actor(c, 'video.write');
    const video = await liveVideo(c);
    const version = await adminVideos.findVersion(db, video.id, idParam(c, 'versionId'));
    if (!version) throw new AppError('not_found', 'Version not found');
    if (version.status !== 'failed') {
      throw new AppError('conflict', 'Only a failed version can be reprocessed');
    }

    const at = clock.now();
    const workflowId = processingInstanceId(version.id, at);
    const started = await adminVideos.beginReprocess(
      db,
      video.id,
      version.id,
      workflowId,
      at,
      auditFor(deps, c, {
        action: 'version.reprocess',
        targetType: 'video_version',
        targetId: version.id,
        metadata: { videoId: video.id, versionNumber: version.number },
        at,
      }),
    );
    if (!started) throw new AppError('conflict', 'Only a failed version can be reprocessed');

    try {
      await workflow.start(version.id, workflowId);
    } catch (err) {
      await versions.markFailed(db, version.id, 'Processing could not be started', workflowId);
      throw err;
    }
    return c.json({ versionId: version.id, status: 'processing', workflowId }, 202);
  });

  return app;
}
