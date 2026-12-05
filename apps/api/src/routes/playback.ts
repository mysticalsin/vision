import {
  AppError,
  buyerShareStillOpen,
  decideAccess,
  deriveLifecycle,
  shareState,
  readObjectBytes,
  resolveRightsGate,
  rewriteManifest,
  rightsVerdict,
  ROOM_SETTING_KEYS,
  verifyGrant,
  type AccessRequest,
  type GrantClaims,
  type RightsGate,
} from '@vision/core';
import {
  adminVideos,
  library,
  personalizedLandingsRepo,
  rooms,
  settingsRepo,
  users,
  viewers,
} from '@vision/db';
import { Hono, type Context } from 'hono';
import type { AppDeps } from '../deps.js';
import { resolveRange } from '../http-range.js';
import type { AppEnv } from '../types.js';

const GRANT_DENIED = 'Invalid or expired playback grant';
const RENDITION = /^\d{3,4}p$/;
const SEGMENT = /^seg_\d{5}\.ts$/;
const RENDITION_PLAYLIST_URI = /^\d{3,4}p\/index\.m3u8$/;

/** A playlist URI this player must not follow. Logged without the URI, which can point off-site. */
function refuseUnexpectedPlaylistUri(): never {
  console.error('playback manifest refused: unexpected playlist URI');
  throw new AppError('validation', 'Playlist is not playable');
}

/** Where a grant's video version keeps its HLS files; derived from signed claims, never from the URL. */
const hlsBase = (claims: GrantClaims) =>
  `videos/${claims.videoId}/versions/${claims.versionId}/hls/`;

type PlaybackFacts = Omit<AccessRequest, 'action' | 'inputValid'>;

/**
 * HLS playback through the Worker. Authentication is the grant in the URL alone (no cookie).
 * Master, rendition, and segment each load the live row and ask `decideAccess`. Buyer manifests
 * and buyer segments also re-check `buyerShareStillOpen` (the same verdict as the screening page,
 * caching only the rights gate for one grant lifetime). Non-viewer segments also re-check story rights.
 * A bad signature stays on `verifyGrant` and keeps its own 403.
 */
export function playbackRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, config, storage } = deps;

  async function grantOf(c: Context<AppEnv>): Promise<GrantClaims> {
    const claims = await verifyGrant(
      c.req.param('grant') ?? '',
      config.secrets.playbackSecret,
      clock.now(),
    );
    if (!claims) throw new AppError('forbidden', GRANT_DENIED);
    return claims;
  }

  /**
   * The stored gate, remembered for one grant lifetime. A segment burst then costs no extra settings read.
   * The rights row itself is not cached, so a revoke is seen on the next segment.
   */
  let gateCache: { at: number; gate: RightsGate } | undefined;
  async function cachedRightsGate(): Promise<RightsGate> {
    const now = clock.now();
    const ttlMs = config.playbackGrantTtlSeconds * 1000;
    if (gateCache && now >= gateCache.at && now - gateCache.at < ttlMs) return gateCache.gate;
    const gate = resolveRightsGate(await settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate));
    gateCache = { at: now, gate };
    return gate;
  }

  /**
   * Buyer grants re-check the same rights verdict as the screening page. One rights-row read, the read that
   * used to load only the audience. A signed-in member's grant has no viewer subject, so the Library is unchanged.
   */
  async function assertBuyerShareStillOpen(claims: GrantClaims): Promise<void> {
    if (!claims.sub.startsWith('viewer:') && !claims.sub.startsWith('public:')) return;
    const [row, gate] = await Promise.all([rooms.rightsOf(db, claims.videoId), cachedRightsGate()]);
    if (!buyerShareStillOpen(row ? rooms.factsOf(row) : null, gate, clock.now())) {
      throw new AppError('not_found', 'Not found');
    }
  }

  async function loadPlayback(claims: GrantClaims): Promise<PlaybackFacts> {
    const [kind, subjectId] = claims.sub.split(':');
    const published = await library.findPublished(db, claims.videoId);
    const publishedHere = published !== null && published.version.id === claims.versionId;
    const preview = publishedHere
      ? null
      : await adminVideos.findVersionWithVideo(db, claims.versionId);
    const base = hlsBase(claims);
    const publishedPrefix =
      published !== null && published.version.id === claims.versionId
        ? published.version.hlsPrefix
        : null;

    if (kind === 'viewer' && subjectId) {
      const share = claims.shareId
        ? await viewers.grantContext(db, {
            shareId: claims.shareId,
            viewerId: subjectId,
            videoId: claims.videoId,
          })
        : null;
      const lifecycle = deriveLifecycle({
        subject: 'viewer',
        email: share?.email ?? null,
        disabledAt: null,
        viewerPresent: share !== null,
        share: share ? { expiresAt: share.expiresAt, revokedAt: share.revokedAt } : null,
        now: clock.now(),
        domainLock: share?.domainLock ?? null,
        invited: share?.invited ?? false,
        shareListsVideo: share !== null,
        videoPublished: publishedHere,
        adminPreview: false,
      });
      return {
        caller: { kind: 'viewer', id: subjectId },
        lifecycle,
        tenantId: claims.videoId,
        resourceTenant: claims.videoId,
        visible: lifecycle === 'active',
        prefixMatches: publishedPrefix === base,
        adminPreview: false,
        published: publishedHere,
        deleted: false,
        hasPrefix: true,
        playable: publishedHere,
        knowledgePresent: false,
        ownerId: null,
        confidentiality: null,
      };
    }

    if (kind === 'public' && subjectId && claims.shareId === subjectId) {
      const share = await viewers.publicGrantContext(db, {
        shareId: subjectId,
        videoId: claims.videoId,
      });
      const unlocked =
        share !== null && (share.domainLock === null || share.domainLock.length === 0);
      const open =
        share !== null &&
        share.accessMode === 'public' &&
        unlocked &&
        shareState(share, clock.now()) === 'active' &&
        publishedHere;
      return {
        caller: { kind: 'viewer', id: `public:${subjectId}` },
        lifecycle: open ? 'active' : 'revoked',
        tenantId: claims.videoId,
        resourceTenant: claims.videoId,
        visible: open,
        prefixMatches: publishedPrefix === base,
        adminPreview: false,
        published: publishedHere,
        deleted: false,
        hasPrefix: true,
        playable: publishedHere,
        knowledgePresent: false,
        ownerId: null,
        confidentiality: null,
      };
    }

    if (kind === 'landing' && subjectId) {
      const allowed =
        publishedHere &&
        (await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
          db,
          subjectId,
          claims.videoId,
        ));
      return {
        caller: { kind: 'viewer', id: `landing:${subjectId}` },
        lifecycle: allowed ? 'active' : 'revoked',
        tenantId: claims.videoId,
        resourceTenant: claims.videoId,
        visible: allowed,
        prefixMatches: publishedPrefix === base,
        adminPreview: false,
        published: publishedHere,
        deleted: false,
        hasPrefix: true,
        playable: publishedHere,
        knowledgePresent: false,
        ownerId: null,
        confidentiality: null,
      };
    }

    const user = kind === 'user' && subjectId ? await users.findById(db, subjectId) : null;
    const previewEligible =
      user !== null &&
      user.disabledAt === null &&
      user.role === 'admin' &&
      preview !== null &&
      preview.version.videoId === claims.videoId &&
      preview.videoStatus !== 'deleted';
    const lifecycle = deriveLifecycle({
      subject: user ? 'staff' : 'absent',
      email: user?.email ?? null,
      disabledAt: user?.disabledAt ?? null,
      viewerPresent: false,
      share: null,
      now: clock.now(),
      domainLock: null,
      invited: false,
      shareListsVideo: false,
      videoPublished: publishedHere,
      adminPreview: previewEligible,
    });
    return {
      caller: user
        ? {
            kind: 'staff',
            id: user.id,
            role: user.role,
            actualAdmin: user.role === 'admin',
          }
        : { kind: 'grant', verified: true },
      lifecycle,
      tenantId: claims.videoId,
      resourceTenant: publishedHere ? claims.videoId : (preview?.version.videoId ?? null),
      visible: publishedHere ? lifecycle === 'active' : previewEligible && lifecycle === 'active',
      prefixMatches: publishedHere
        ? publishedPrefix === base
        : preview !== null && preview.version.hlsPrefix === base,
      adminPreview: previewEligible,
      published: publishedHere,
      deleted: preview?.videoStatus === 'deleted',
      hasPrefix: true,
      playable: publishedHere,
      knowledgePresent: false,
      ownerId: null,
      confidentiality: null,
    };
  }

  async function authorizePlayback(
    claims: GrantClaims,
    action: 'play.manifest' | 'play.segment',
    inputValid: boolean,
    invalidMessage: string,
  ): Promise<void> {
    const decision = decideAccess({ ...(await loadPlayback(claims)), action, inputValid });
    if (decision.outcome === 'allow') return;
    if (decision.outcome === 'invalid') throw new AppError('validation', invalidMessage);
    if (decision.outcome === 'not_found') throw new AppError('not_found', 'Not found');
    throw new AppError('forbidden', GRANT_DENIED);
  }

  /**
   * Story rights for non-viewer segments, after `authorizePlayback` and before any object read.
   * Revoked and expired refuse the segment. Any other outcome is unchanged.
   */
  async function authorizeStoryRights(claims: GrantClaims): Promise<void> {
    const [row, gate] = await Promise.all([rooms.rightsOf(db, claims.videoId), cachedRightsGate()]);
    const verdict = rightsVerdict(row ? rooms.factsOf(row) : null, gate, clock.now());
    if (verdict.block === 'revoked' || verdict.block === 'expired') {
      throw new AppError('forbidden', 'Playback is no longer available');
    }
  }

  async function serveManifest(
    c: Context<AppEnv>,
    claims: GrantClaims,
    path: string,
    makeUrl: (uri: string) => string,
  ): Promise<Response> {
    const bytes = await readObjectBytes(storage, `${hlsBase(claims)}${path}`);
    if (!bytes) throw new AppError('not_found', 'Not found');
    const text = rewriteManifest(new TextDecoder().decode(bytes), makeUrl);
    return c.body(text, 200, {
      'Content-Type': 'application/vnd.apple.mpegurl',
      'Cache-Control': 'private, no-store',
    });
  }

  app.get('/api/play/:grant/master.m3u8', async (c) => {
    const claims = await grantOf(c);
    await authorizePlayback(claims, 'play.manifest', true, 'Invalid rendition');
    await assertBuyerShareStillOpen(claims);
    const grant = c.req.param('grant');
    return serveManifest(c, claims, 'master.m3u8', (uri) => {
      // Only the ladder's own playlists may appear; anything else (an absolute URL, a path out of the video) is a
      // broken manifest and is never passed on to the player.
      if (!RENDITION_PLAYLIST_URI.test(uri)) refuseUnexpectedPlaylistUri();
      return `/api/play/${grant}/${uri}`;
    });
  });

  app.get('/api/play/:grant/:rendition/index.m3u8', async (c) => {
    const claims = await grantOf(c);
    const rendition = c.req.param('rendition');
    await authorizePlayback(
      claims,
      'play.manifest',
      RENDITION.test(rendition),
      'Invalid rendition',
    );
    await assertBuyerShareStillOpen(claims);
    const grant = c.req.param('grant');
    return serveManifest(c, claims, `${rendition}/index.m3u8`, (uri) => {
      if (!SEGMENT.test(uri)) refuseUnexpectedPlaylistUri();
      return `/api/play/${grant}/${rendition}/${uri}`;
    });
  });

  app.get('/api/play/:grant/:rendition/:segment', async (c) => {
    const claims = await grantOf(c);
    const rendition = c.req.param('rendition');
    const segment = c.req.param('segment');
    // Exact shapes only, and only after decideAccess allows. A withdrawn grant is 403 for a bad name.
    await authorizePlayback(
      claims,
      'play.segment',
      RENDITION.test(rendition) && SEGMENT.test(segment),
      'Invalid segment path',
    );
    if (claims.sub.startsWith('viewer:')) {
      await assertBuyerShareStillOpen(claims);
    } else {
      await authorizeStoryRights(claims);
    }
    const key = `${hlsBase(claims)}${rendition}/${segment}`;
    // Revoked or expired story rights were re-checked above, including a byte range, so a cache must not
    // keep the bytes. `authorizeManifest` is the subject and publication check, not that verdict.
    const headers = {
      'Content-Type': 'video/mp2t',
      'Cache-Control': 'private, no-store',
      'Accept-Ranges': 'bytes',
    };

    const rangeHeader = c.req.header('Range');
    if (rangeHeader) {
      const info = await storage.head(key);
      if (!info) throw new AppError('not_found', 'Not found');
      const range = resolveRange(rangeHeader, info.size);
      if (range.kind === 'unsatisfiable') {
        return new Response(null, {
          status: 416,
          headers: {
            ...headers,
            'Cache-Control': 'no-store',
            'Content-Range': `bytes */${info.size}`,
          },
        });
      }
      if (range.kind === 'partial') {
        const part = await storage.get(key, {
          range: { offset: range.offset, length: range.length },
        });
        if (!part) throw new AppError('not_found', 'Not found');
        return new Response(part.body, {
          status: 206,
          headers: {
            ...headers,
            'Content-Length': String(range.length),
            'Content-Range': `bytes ${range.offset}-${range.offset + range.length - 1}/${info.size}`,
          },
        });
      }
    }

    const object = await storage.get(key);
    if (!object) throw new AppError('not_found', 'Not found');
    return new Response(object.body, {
      headers: { ...headers, 'Content-Length': String(object.size) },
    });
  });

  return app;
}
