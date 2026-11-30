import {
  AppError,
  rewriteManifest,
  verifyGrant,
  readObjectBytes,
  resolveRightsGate,
  rightsVerdict,
  ROOM_SETTING_KEYS,
  shareState,
  type GrantClaims,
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

/**
 * HLS playback through the Worker. Authentication is the grant in the URL alone (no cookie), so staff and the
 * external viewers of Screenings use the same routes. Manifests and segments re-check who may watch on every
 * fetch, so a revoked share, a disabled account or a lost admin role stops playback on the next request,
 * including a byte range of a segment already in flight. Segments also re-check the story-rights verdict, so
 * a revoked or expired story stops the next segment the same way.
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
   * Who may keep playing. User grants need a user who still exists and is not disabled. Viewer grants need their
   * Screening to be live (it exists, is not revoked, has not expired) and still to list this video, and the viewer
   * to belong to it. A viewer grant without a share is never honoured. Manifests and segments both call this,
   * through `authorizeManifest`, before any object is read.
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
    if (kind === 'landing' && subjectId) {
      const allowed = await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
        db,
        subjectId,
        claims.videoId,
      );
      if (allowed) return;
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

  /**
   * Story rights, after `authorizeManifest` and before any object read. `rightsVerdict` is the only rule.
   * Revoked and expired refuse the segment. Any other outcome is unchanged.
   */
  async function authorizeStoryRights(claims: GrantClaims): Promise<void> {
    const [row, gateValue] = await Promise.all([
      rooms.rightsOf(db, claims.videoId),
      settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate),
    ]);
    const verdict = rightsVerdict(
      row ? rooms.factsOf(row) : null,
      resolveRightsGate(gateValue),
      clock.now(),
    );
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
    await authorizeManifest(claims);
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
    if (!RENDITION.test(rendition)) throw new AppError('validation', 'Invalid rendition');
    await authorizeManifest(claims);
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
    // Exact shapes only: whatever the router decoded, nothing but digits, `p`, `seg_`, `.ts` reaches the key.
    if (!RENDITION.test(rendition) || !SEGMENT.test(segment)) {
      throw new AppError('validation', 'Invalid segment path');
    }
    await authorizeManifest(claims);
    await authorizeStoryRights(claims);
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
