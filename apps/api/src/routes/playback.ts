import {
  AppError,
  buyerShareStillOpen,
  resolveRightsGate,
  rewriteManifest,
  ROOM_SETTING_KEYS,
  verifyGrant,
  readObjectBytes,
  shareState,
  type GrantClaims,
  type RightsGate,
} from '@vision/core';
import { adminVideos, library, rooms, settingsRepo, users, viewers } from '@vision/db';
import { Hono, type Context } from 'hono';
import type { AppDeps } from '../deps.js';
import { resolveRange } from '../http-range.js';
import type { AppEnv } from '../types.js';

const RENDITION = /^\d{3,4}p$/;
const SEGMENT = /^seg_\d{5}\.ts$/;
const RENDITION_PLAYLIST_URI = /^\d{3,4}p\/index\.m3u8$/;

/** Where a grant's video version keeps its HLS files; derived from signed claims, never from the URL. */
const hlsBase = (claims: GrantClaims) =>
  `videos/${claims.videoId}/versions/${claims.versionId}/hls/`;

/**
 * HLS playback through the Worker. Authentication is the grant in the URL alone (no cookie), so staff and the
 * external viewers of Screenings use the same routes. A buyer manifest and a buyer segment both re-check
 * `buyerShareStillOpen` (the same verdict as the screening page). The rights row is read every time, which is
 * the read that already loaded the audience. The rights gate is cached for one grant lifetime, so a segment
 * does not add a settings read. A revoked share or a disabled staff member still waits for the grant to expire.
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
    if (!claims) throw new AppError('forbidden', 'Invalid or expired playback grant');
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
    if (!claims.sub.startsWith('viewer:')) return;
    const [row, gate] = await Promise.all([rooms.rightsOf(db, claims.videoId), cachedRightsGate()]);
    if (!buyerShareStillOpen(row ? rooms.factsOf(row) : null, gate, clock.now())) {
      throw new AppError('not_found', 'Not found');
    }
  }

  /**
   * Who may keep playing. User grants need a user who still exists and is not disabled. Viewer grants need their
   * Screening to be live (it exists, is not revoked, has not expired) and still to list this video, and the viewer
   * to belong to it; the published-version check is `authorizeManifest`'s. A viewer grant without a share is
   * never honoured. A revoked share is not checked on segments: that playback ends when the grant expires
   * (at most `PLAYBACK_GRANT_TTL_SECONDS`, 300 seconds by default; longer for native HLS). A buyer segment does
   * re-check story rights, in `assertBuyerShareStillOpen`.
   */
  async function authorizeSubject(claims: GrantClaims): Promise<void> {
    const [kind, subjectId] = claims.sub.split(':');
    if (kind === 'user' && subjectId) {
      const user = await users.findById(db, subjectId);
      if (user && user.disabledAt === null) return;
    }
    if (kind === 'viewer' && subjectId && claims.shareId) {
      const share = await viewers.grantContext(db, {
        shareId: claims.shareId,
        viewerId: subjectId,
        videoId: claims.videoId,
      });
      if (share && shareState(share, clock.now()) === 'active') return;
    }
    throw new AppError('forbidden', 'Playback is no longer available');
  }

  /**
   * The grant is honoured for the video's current published version while the video is published. The one other
   * case is an admin previewing a version that is not (or no longer) the published one.
   */
  async function authorizeManifest(claims: GrantClaims): Promise<void> {
    const found = await library.findPublished(db, claims.videoId);
    if (!found || found.version.id !== claims.versionId) {
      await authorizeAdminPreview(claims);
      return;
    }
    await assertBuyerShareStillOpen(claims);
    await authorizeSubject(claims);
    if (found.version.hlsPrefix !== hlsBase(claims)) throw new AppError('not_found', 'Not found');
  }

  /** A user grant for any processed version of a live video, honoured only while that user is an active admin. */
  async function authorizeAdminPreview(claims: GrantClaims): Promise<void> {
    const [kind, userId] = claims.sub.split(':');
    const user = kind === 'user' && userId ? await users.findById(db, userId) : null;
    if (!user || user.disabledAt !== null || user.role !== 'admin') {
      throw new AppError('forbidden', 'Playback is no longer available');
    }
    const found = await adminVideos.findVersionWithVideo(db, claims.versionId);
    if (
      !found ||
      found.videoStatus === 'deleted' ||
      found.version.videoId !== claims.videoId ||
      found.version.hlsPrefix !== hlsBase(claims)
    ) {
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
    await authorizeManifest(claims);
    const grant = c.req.param('grant');
    return serveManifest(c, claims, 'master.m3u8', (uri) => {
      // Only the ladder's own playlists may appear; anything else (an absolute URL, a path out of the video) is a
      // broken manifest and is never passed on to the player.
      if (!RENDITION_PLAYLIST_URI.test(uri))
        throw new Error('master manifest holds an unexpected URI');
      return `/api/play/${grant}/${uri}`;
    });
  });

  app.get('/api/play/:grant/:rendition/index.m3u8', async (c) => {
    const claims = await grantOf(c);
    const rendition = c.req.param('rendition');
    if (!RENDITION.test(rendition)) throw new AppError('validation', 'Invalid rendition');
    await authorizeManifest(claims);
    const grant = c.req.param('grant');
    return serveManifest(c, claims, `${rendition}/index.m3u8`, (uri) => {
      if (!SEGMENT.test(uri)) throw new Error('rendition manifest holds an unexpected URI');
      return `/api/play/${grant}/${rendition}/${uri}`;
    });
  });

  app.get('/api/play/:grant/:rendition/:segment', async (c) => {
    const claims = await grantOf(c);
    const rendition = c.req.param('rendition');
    const segment = c.req.param('segment');
    // Exact shapes only: whatever the router decoded, nothing but digits, `p`, `seg_`, `.ts` reaches the key.
    if (!RENDITION.test(rendition) || !SEGMENT.test(segment)) {
      throw new AppError('validation', 'Invalid segment path');
    }
    await assertBuyerShareStillOpen(claims);
    const key = `${hlsBase(claims)}${rendition}/${segment}`;
    const headers = {
      'Content-Type': 'video/mp2t',
      'Cache-Control': 'private, max-age=60',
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
