import { AppError, verifyMediaCallbackToken, verifyMediaToken } from '@vision/core';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import type { AppEnv } from '../types.js';

const ROUTE = '/internal/storage/';
const CALLBACK_ROUTE = '/internal/media/callback';
const MAX_PUT_BYTES = 100 * 1024 * 1024;
const DEFAULT_CONTENT_TYPE = 'application/octet-stream';

/**
 * The key exactly as the client sent it, percent-decoded once. Read from the raw URL, not from the
 * router's path (which has already been decoded in part), so a later layer can never decode it again.
 */
function keyOf(rawUrl: string): string {
  const { pathname } = new URL(rawUrl);
  if (!pathname.startsWith(ROUTE))
    throw new AppError('forbidden', 'Key is outside the token scope');
  const raw = pathname.slice(ROUTE.length);
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new AppError('validation', 'Malformed key encoding');
  }
}

function bearerToken(header: string | undefined): string {
  const match = /^Bearer (\S+)$/.exec(header ?? '');
  if (!match?.[1]) throw new AppError('unauthenticated', 'Missing or invalid token');
  return match[1];
}

/**
 * Storage and completion-callback endpoints for the media container, which runs outside the Worker
 * and holds no R2 credentials. Authenticated only by a scoped, expiring media token (never a session
 * cookie); the CSRF gate exempts /internal/*. Mounted before any /api session middleware matters.
 */
export function internalStorageRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use(`${ROUTE}*`, async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.use(CALLBACK_ROUTE, async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  app.post(CALLBACK_ROUTE, async (c) => {
    const token = bearerToken(c.req.header('Authorization'));
    const checked = await verifyMediaCallbackToken(
      token,
      deps.config.secrets.mediaTokenSecret,
      deps.clock.now(),
    );
    if (checked.verdict !== 'allowed') {
      if (checked.verdict === 'unauthenticated') {
        throw new AppError('unauthenticated', 'Invalid or expired token');
      }
      throw new AppError('forbidden', 'Token is not bound to a workflow run');
    }
    if (deps.workflow.notify) {
      let state = 'done';
      try {
        const parsed = (await c.req.json()) as { state?: unknown };
        if (parsed.state === 'done' || parsed.state === 'failed') state = parsed.state;
      } catch {
        // Optional body; the pipeline always verifies final state from the container/storage.
      }
      try {
        await deps.workflow.notify(checked.runId, 'media-done', { state });
      } catch {
        // Workflow may have already moved past waitForEvent or completed; never fail the container.
      }
    }
    return c.body(null, 204);
  });

  app.on(['GET', 'PUT'], `${ROUTE}*`, async (c) => {
    const method = c.req.method === 'PUT' ? 'PUT' : 'GET';
    const token = bearerToken(c.req.header('Authorization'));
    const key = keyOf(c.req.url);

    const verdict = await verifyMediaToken(
      token,
      { key, method },
      deps.config.secrets.mediaTokenSecret,
      deps.clock.now(),
    );
    if (verdict === 'unauthenticated')
      throw new AppError('unauthenticated', 'Invalid or expired token');
    if (verdict === 'forbidden') throw new AppError('forbidden', 'Key is outside the token scope');

    if (method === 'GET') {
      const object = await deps.storage.get(key);
      if (!object) throw new AppError('not_found', 'No such object');
      return c.body(object.body, 200, {
        'Content-Type': object.contentType,
        'Content-Length': String(object.size),
        ETag: object.etag,
      });
    }

    const declared = c.req.header('Content-Length');
    if (declared === undefined) throw new AppError('length_required', 'Content-Length is required');
    if (!/^\d{1,15}$/.test(declared)) throw new AppError('validation', 'Invalid Content-Length');
    const size = Number(declared);
    if (size > MAX_PUT_BYTES)
      throw new AppError('payload_too_large', 'Object is larger than 100 MiB');

    const body = c.req.raw.body ?? new Uint8Array(0);
    await deps.storage.put(key, body, {
      contentType: c.req.header('Content-Type') || DEFAULT_CONTENT_TYPE,
      size,
    });
    return c.body(null, 204);
  });

  return app;
}
