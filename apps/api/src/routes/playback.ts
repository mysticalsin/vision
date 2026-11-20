import {
  AppError,
  domainLockAllows,
  rewriteManifest,
  verifyGrant,
  readObjectBytes,
  shareState,
  type GrantClaims,
} from '@vision/core';
import { adminVideos, library, privacy, users, viewers } from '@vision/db';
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
 * external viewers of Screenings use the same routes. Every manifest and every segment re-reads the live access
 * row after the signature and expiry succeed. A grant that has not reached `exp` is not enough.
 */
export function playbackRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, config, storage } = deps;

  /**
   * One body for every access refusal on these routes: a bad signature, an expired grant, a removed viewer,
   * a closed or expired screening, a domain lock, a disabled user, an archived video, a deleted video. The
   * body does not say which. `securityHeaders` adds `no-store` because this error sets no cache policy.
   */
  const denied = () => new AppError('forbidden', 'Invalid or expired playback grant');

  async function grantOf(c: Context<AppEnv>): Promise<GrantClaims> {
    const claims = await verifyGrant(
      c.req.param('grant') ?? '',
      config.secrets.playbackSecret,
      clock.now(),
    );
    if (!claims) throw denied();
    return claims;
  }

  /**
   * Who may keep playing. User grants need a user who still exists and is not disabled. Viewer grants need
   * their screening to be live (`shareState`), the viewer to still belong to it, the share to still list this
   * video (both are the `grantContext` join), and the domain lock to allow the address or an invite. The
   * published-version check is `authorizeManifest`'s. A viewer grant without a share is never honoured.
   */
  async function authorizeSubject(claims: GrantClaims): Promise<void> {
    const [kind, subjectId] = claims.sub.split(':');
    if (kind === 'user' && subjectId) {
      const user = await users.findById(db, subjectId);
      if (user && user.disabledAt === null) return;
      throw denied();
    }
    if (kind === 'viewer' && subjectId && claims.shareId) {
      const share = await viewers.grantContext(db, {
        shareId: claims.shareId,
        viewerId: subjectId,
        videoId: claims.videoId,
      });
      // Missing row: the viewer was removed, or the share no longer lists this video.
      if (!share) throw denied();
      // Room close is `revoked_at`. Expiry is `expiresAt <= now`. `shareState` is that order.
      if (shareState(share, clock.now()) !== 'active') throw denied();
      // Erase keeps the id and writes `erased` or `erased:<id>`. Grants are not stored, so this marker is what ends them.
      if (share.email === privacy.ERASED || share.email.startsWith(`${privacy.ERASED}:`)) {
        throw denied();
      }
      if (!domainLockAllows(share.domainLock, share.email, share.invited)) throw denied();
      return;
    }
    throw denied();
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
    if (!user || user.disabledAt !== null || user.role !== 'admin') throw denied();
    const found = await adminVideos.findVersionWithVideo(db, claims.versionId);
    if (
      !found ||
      found.videoStatus === 'deleted' ||
      found.version.videoId !== claims.videoId ||
      found.version.hlsPrefix !== hlsBase(claims)
    ) {
      throw denied();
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
    // Access before the path shape, so a withdrawn grant is the same 403 for a bad path and a real segment.
    await authorizeManifest(claims);
    const rendition = c.req.param('rendition');
    const segment = c.req.param('segment');
    // Exact shapes only: whatever the router decoded, nothing but digits, `p`, `seg_`, `.ts` reaches the key.
    if (!RENDITION.test(rendition) || !SEGMENT.test(segment)) {
      throw new AppError('validation', 'Invalid segment path');
    }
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
