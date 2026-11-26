import {
  AppError,
  LANDING_CONSENT_POLICY_VERSION,
  LANDING_COOKIE,
  LandingConsentBody,
  LandingSlugSchema,
  LandingViewEventBody,
  landingSessionExpiry,
  nativeGrantTtlSeconds,
  newId,
  newViewerSessionToken,
  parseLandingCookie,
  PlaybackGrantBody,
  sessionIdHash,
  signGrant,
} from '@vision/core';
import { landings, library } from '@vision/db';
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppDeps } from '../deps.js';
import type { AppEnv } from '../types.js';
import { parseJson, parseOptionalJson } from '../validate.js';

const hlsPrefixOf = (videoId: string, versionId: string) =>
  `videos/${videoId}/versions/${versionId}/hls/`;

/**
 * Public LandingPack pages. A visit is recorded only by `POST .../events`, and that insert
 * refuses a visitor whose latest choice is not allow. Playback does not record a visit.
 */
export function publicLandingRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, config } = deps;

  app.use('/api/public/l/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  });

  function requireSlug(c: Context<AppEnv>): string {
    const slug = c.req.param('slug') ?? '';
    const parsed = LandingSlugSchema.safeParse(slug);
    if (!parsed.success || parsed.data !== slug) throw new AppError('not_found', 'Not found');
    return parsed.data;
  }

  async function publishedPack(slug: string) {
    const pack = await landings.findBySlug(db, slug);
    if (!pack || pack.status !== 'published') return null;
    return pack;
  }

  async function playable(videoId: string) {
    const found = await library.findPublished(db, videoId);
    if (!found?.version.hlsPrefix) return null;
    if (found.version.hlsPrefix !== hlsPrefixOf(found.video.id, found.version.id)) return null;
    return found;
  }

  async function issueGrant(packId: string, videoId: string, native: boolean) {
    const found = await playable(videoId);
    if (!found) return null;
    const ttlSeconds = native
      ? nativeGrantTtlSeconds(found.version.durationMs)
      : config.playbackGrantTtlSeconds;
    const now = clock.now();
    const exp = now + ttlSeconds * 1000;
    const grant = await signGrant(
      {
        sub: `landing:${packId}`,
        videoId: found.video.id,
        versionId: found.version.id,
        exp,
      },
      config.secrets.playbackSecret,
    );
    return { grant, exp, now, base: `/api/play/${grant}/` };
  }

  async function sessionFor(c: Context<AppEnv>, packId: string) {
    const token = parseLandingCookie(getCookie(c, LANDING_COOKIE));
    if (!token) return null;
    const hash = await sessionIdHash(config.secrets.sessionPepper, token);
    return landings.findSession(db, [hash], packId, clock.now());
  }

  app.get('/api/public/l/:slug', async (c) => {
    const slug = requireSlug(c);
    const pack = await publishedPack(slug);
    if (!pack) throw new AppError('not_found', 'Not found');
    const media = await issueGrant(pack.id, pack.videoId, false);
    if (!media) {
      return c.json({
        state: 'unavailable' as const,
        slug,
        message: 'This page is not available right now.',
      });
    }
    const session = await sessionFor(c, pack.id);
    const analytics = session
      ? await landings.latestAnalytics(db, session.visitorId, LANDING_CONSENT_POLICY_VERSION)
      : null;
    return c.json({
      state: 'published' as const,
      slug,
      packId: pack.id,
      blocks: pack.document.blocks,
      media,
      consent: { policyVersion: LANDING_CONSENT_POLICY_VERSION, analytics },
    });
  });

  app.post('/api/public/l/:slug/playback-grant', async (c) => {
    const slug = requireSlug(c);
    const pack = await publishedPack(slug);
    if (!pack) throw new AppError('not_found', 'Not found');
    const body = await parseOptionalJson(c, PlaybackGrantBody);
    const media = await issueGrant(pack.id, pack.videoId, body.native === true);
    if (!media) throw new AppError('not_found', 'Video not available');
    return c.json(media);
  });

  app.post('/api/public/l/:slug/consent', async (c) => {
    const slug = requireSlug(c);
    const pack = await publishedPack(slug);
    if (!pack) throw new AppError('not_found', 'Not found');
    const body = await parseJson(c, LandingConsentBody);
    const at = clock.now();
    const { token, idHash } = await newViewerSessionToken(config.secrets.sessionPepper);
    const recorded = await landings.recordConsent(db, {
      visitorId: newId(at),
      consentId: newId(at + 1),
      sessionHash: idHash,
      packId: pack.id,
      email: body.email,
      analytics: body.analytics,
      policyVersion: body.policyVersion,
      at,
      expiresAt: landingSessionExpiry(at),
    });
    setCookie(c, LANDING_COOKIE, token, {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: landingSessionExpiry(0) / 1000,
    });
    return c.json({
      analytics: body.analytics,
      policyVersion: body.policyVersion,
      visitorId: recorded.visitorId,
    });
  });

  app.post('/api/public/l/:slug/events', async (c) => {
    const slug = requireSlug(c);
    const pack = await publishedPack(slug);
    if (!pack) throw new AppError('not_found', 'Not found');
    await parseJson(c, LandingViewEventBody);
    const session = await sessionFor(c, pack.id);
    if (!session) throw new AppError('unauthenticated', 'Allow recording on this page first');
    const at = clock.now();
    const event = await landings.recordView(db, {
      id: newId(at),
      packId: pack.id,
      visitorId: session.visitorId,
      occurredAt: at,
      policyVersion: LANDING_CONSENT_POLICY_VERSION,
    });
    if (!event) {
      throw new AppError('forbidden', 'Nothing is recorded until you allow it', {
        reason: 'consent_required',
      });
    }
    return c.json({ recorded: true as const, event }, 201);
  });

  return app;
}
