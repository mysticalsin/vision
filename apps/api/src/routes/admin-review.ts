import {
  AppError,
  assertCan,
  frameKey,
  normalizeOrg,
  PlaybackGrantBody,
  nativeGrantTtlSeconds,
  signGrant,
  ResolveDetectionBody,
  ReviewQuery,
  newId,
} from '@vision/core';
import { adminVideos, catalog, detectionsRepo, schema, videos } from '@vision/db';
import { eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson, parseOptionalJson, parseQuery } from '../validate.js';

const FRAME_INDEX = /\/frames\/(\d+)\.jpg$/;

/** Review: the payload an admin decides on, the evidence images, and resolving customer-name detections. */
export function adminReviewRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, storage, config } = deps;

  const requireAdminAction = (
    c: Context<AppEnv>,
    action: 'video.read_unpublished' | 'video.write',
  ) => assertCan(currentUser(c), action);

  app.get('/api/admin/videos/:id/review', async (c) => {
    requireAdminAction(c, 'video.read_unpublished');
    const video = await videos.findById(db, idParam(c, 'id'));
    if (!video || video.status === 'deleted') throw new AppError('not_found', 'Video not found');
    const { versionId: requested } = parseQuery(c, ReviewQuery);
    const versionId = requested ?? video.currentVersionId;
    if (!versionId) throw new AppError('not_found', 'Video has no version');
    const version = await adminVideos.findVersion(db, video.id, versionId);
    if (!version) throw new AppError('not_found', 'Version not found');

    const [[analysis], detections, terms] = await Promise.all([
      db
        .select()
        .from(schema.videoAnalysis)
        .where(eq(schema.videoAnalysis.versionId, version.id))
        .limit(1),
      detectionsRepo.listForVersion(db, version.id),
      db.select().from(schema.taxonomyTerms).where(eq(schema.taxonomyTerms.active, true)),
    ]);

    // The suggestions as the model gave them, plus the taxonomy terms they match (by name), ready to apply.
    const raw = analysis?.suggestions ?? {};
    const byName = (kind: string, name: string | undefined) =>
      name === undefined
        ? null
        : (terms.find((t) => t.kind === kind && t.name.toLowerCase() === name.toLowerCase())?.id ??
          null);
    const suggestions = {
      ...raw,
      serviceLineId: byName('service_line', raw.serviceLine),
      offerId: byName('offer', raw.offer),
      useCaseIds: (raw.useCases ?? [])
        .map((name) => byName('use_case', name))
        .filter((id): id is string => id !== null),
    };

    return c.json({
      video,
      version,
      analysis: analysis ?? null,
      detections: detections.map((d) => ({
        id: d.id,
        text: d.text,
        normalized: d.normalized,
        source: d.source,
        startMs: d.startMs,
        confidence: d.confidence,
        status: d.status,
        matchedCustomerId: d.matchedCustomerId,
        matchedCustomerName: d.matchedCustomerName,
        resolutionNote: d.resolutionNote,
        resolvedBy: d.resolvedBy,
        resolvedAt: d.resolvedAt,
        frameUrl: frameUrlOf(version.id, d.frameKey),
      })),
      suggestions,
    });
  });

  /** The evidence frame behind a detection, served through this admin-guarded route (no signed URL). */
  function frameUrlOf(versionId: string, key: string | null): string | null {
    const n = key ? FRAME_INDEX.exec(key)?.[1] : undefined;
    return n === undefined ? null : `/api/admin/versions/${versionId}/frames/${n}`;
  }

  /** Streams a stored image of a version; `key` is always built from that version's own ids. */
  async function image(c: Context<AppEnv>, key: string | null) {
    if (!key) throw new AppError('not_found', 'Not found');
    const object = await storage.get(key);
    if (!object) throw new AppError('not_found', 'Not found');
    return new Response(object.body, {
      headers: {
        'Content-Type': object.contentType.startsWith('image/') ? object.contentType : 'image/jpeg',
        'Content-Length': String(object.size),
        'Cache-Control': 'private, max-age=300',
      },
    });
  }

  async function versionOf(c: Context<AppEnv>) {
    requireAdminAction(c, 'video.read_unpublished');
    const found = await adminVideos.findVersionWithVideo(db, idParam(c, 'versionId'));
    if (!found || found.videoStatus === 'deleted') throw new AppError('not_found', 'Not found');
    return found.version;
  }

  app.get('/api/admin/versions/:versionId/frames/:n', async (c) => {
    const version = await versionOf(c);
    const raw = c.req.param('n') ?? '';
    if (!/^\d{1,6}$/.test(raw)) throw new AppError('not_found', 'Not found');
    // The index stays as written (`000`): the container zero-pads frame names.
    return image(c, frameKey(version.videoId, version.id, raw));
  });

  /**
   * A grant to watch one version before it is published. Same format as every grant, bound to this version; the
   * play routes honour it only for a user who is an admin when the manifest is fetched.
   */
  app.post('/api/admin/versions/:versionId/playback-grant', async (c) => {
    const version = await versionOf(c);
    if (!version.hlsPrefix) throw new AppError('not_found', 'This version has not been processed');
    const body = await parseOptionalJson(c, PlaybackGrantBody);
    const ttlSeconds = body.native
      ? nativeGrantTtlSeconds(version.durationMs)
      : config.playbackGrantTtlSeconds;
    const exp = clock.now() + ttlSeconds * 1000;
    const grant = await signGrant(
      {
        sub: `user:${currentUser(c).id}`,
        videoId: version.videoId,
        versionId: version.id,
        exp,
      },
      config.secrets.playbackSecret,
    );
    c.header('Cache-Control', 'private, no-store');
    return c.json({ grant, exp, now: clock.now(), base: `/api/play/${grant}/` });
  });

  app.get('/api/admin/versions/:versionId/poster', async (c) => {
    const version = await versionOf(c);
    // Only a poster inside this version's own prefix is served.
    const prefix = `videos/${version.videoId}/versions/${version.id}/`;
    return image(c, version.posterKey?.startsWith(prefix) ? version.posterKey : null);
  });

  app.post('/api/admin/detections/:id/resolve', async (c) => {
    requireAdminAction(c, 'video.write');
    const user = currentUser(c);
    const detection = await detectionsRepo.findById(db, idParam(c, 'id'));
    if (!detection) throw new AppError('not_found', 'Detection not found');
    const found = await adminVideos.findVersionWithVideo(db, detection.versionId);
    if (!found || found.videoStatus === 'deleted')
      throw new AppError('not_found', 'Detection not found');
    const video = await videos.findById(db, detection.videoId);
    if (!video) throw new AppError('not_found', 'Detection not found');

    if (found.version.status !== 'needs_review' && found.version.status !== 'ready') {
      throw new AppError('conflict', 'The version is not ready for review');
    }
    // What is live is not edited in place: a published version's review is locked.
    if (video.publishedVersionId === detection.versionId) {
      throw new AppError(
        'conflict',
        'The published version cannot be re-reviewed; upload a new version',
      );
    }

    const body = await parseJson(c, ResolveDetectionBody);
    const at = clock.now();
    const by = { userId: user.id, at };
    // Detected organisation names stay out of the audit log: it outlives a deleted video.
    const metadata = { versionId: detection.versionId, videoId: detection.videoId };
    let outcome: detectionsRepo.ResolveOutcome;

    if (body.action === 'dismiss') {
      let ignore: { name: string; normalized: string } | null = null;
      if (body.ignoreForever) {
        const normalized = normalizeOrg(detection.text);
        // Known customers always win: an organisation that is (or matches) a customer is never ignored.
        if (
          detection.matchedCustomerId ||
          (await detectionsRepo.customerNamed(db, detection.text))
        ) {
          throw new AppError(
            'conflict',
            'This organisation is a known customer and cannot be ignored',
          );
        }
        if (normalized === '')
          throw new AppError('validation', 'This text cannot be added to the ignore list');
        ignore = { name: detection.text, normalized };
      }
      outcome = await detectionsRepo.dismiss(
        db,
        detection,
        body.reason,
        ignore,
        by,
        auditFor(deps, c, {
          action: 'detection.dismiss',
          targetType: 'detection',
          targetId: detection.id,
          metadata: { ...metadata, ignoreForever: ignore !== null },
          at,
        }),
      );
    } else if ('customerId' in body) {
      const customer = await catalog.findCustomer(db, body.customerId);
      if (!customer) throw new AppError('not_found', 'Customer not found');
      outcome = await detectionsRepo.confirmExisting(
        db,
        detection,
        customer,
        body.addAlias,
        by,
        auditFor(deps, c, {
          action: 'detection.confirm',
          targetType: 'detection',
          targetId: detection.id,
          metadata: {
            ...metadata,
            customerId: customer.id,
            ...(body.addAlias ? { aliasAdded: true } : {}),
          },
          at,
        }),
      );
    } else {
      const existing = await detectionsRepo.customerNamed(db, body.newCustomerName);
      if (existing) {
        throw new AppError('conflict', 'A customer with this name already exists', {
          customerId: existing.id,
        });
      }
      const aliases = [detection.text, body.addAlias].filter(
        (a): a is string =>
          a !== undefined &&
          a.length <= 120 &&
          !detectionsRepo.coversName([body.newCustomerName], a),
      );
      const customer = {
        id: newId(at),
        name: body.newCustomerName,
        aliases: dedupeAliases(aliases),
      };
      outcome = await detectionsRepo.confirmNew(
        db,
        detection,
        customer,
        by,
        auditFor(deps, c, {
          action: 'detection.confirm',
          targetType: 'detection',
          targetId: detection.id,
          metadata: { ...metadata, customerId: customer.id, newCustomer: true },
          at,
        }),
      );
    }

    if (outcome === 'aliases_full') {
      throw new AppError('conflict', 'This customer already has the maximum number of aliases');
    }
    if (outcome === 'locked') {
      throw new AppError(
        'conflict',
        'The review changed (the version was published); nothing was saved',
      );
    }

    const [updated] = await detectionsRepo
      .listForVersion(db, detection.versionId)
      .then((rows) => rows.filter((d) => d.id === detection.id));
    return c.json({ detection: updated });
  });

  return app;
}

function dedupeAliases(aliases: string[]): string[] {
  const seen = new Set<string>();
  return aliases.filter((a) => {
    const key = normalizeOrg(a) || a.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
