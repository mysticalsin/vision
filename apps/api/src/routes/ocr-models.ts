/**
 * Serves pinned model files from the existing media bucket.
 * A knowledge administrator can read them. The path cannot leave `models/`.
 */
import { AppError, hasSection } from '@vision/core';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import { resolveRange } from '../http-range.js';
import type { AppEnv } from '../types.js';

const CACHE = 'private, max-age=31536000, immutable';

/** Object key for a `/models/...` path, or null when the path is not a single object under that prefix. */
export function ocrModelKey(path: string): string | null {
  const query = path.indexOf('?');
  const pathname = query === -1 ? path : path.slice(0, query);
  if (!pathname.startsWith('/models/')) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\\') || decoded.includes('\0')) return null;
  const rest = decoded.slice('/models/'.length);
  if (rest === '' || rest.endsWith('/')) return null;
  const segments = rest.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null;
  }
  return `models/${segments.join('/')}`;
}

export function ocrModelRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/models/*', async (c) => {
    const user = c.var.user;
    if (!user) throw new AppError('unauthenticated', 'Sign in required');
    if (!hasSection(user.sections, 'knowledge')) {
      throw new AppError('forbidden', 'Admin access required');
    }
    const key = ocrModelKey(c.req.path);
    if (!key) throw new AppError('not_found', 'Not found');

    const headers = {
      'Cache-Control': CACHE,
      'Accept-Ranges': 'bytes',
      'Content-Type': 'application/octet-stream',
    };
    const rangeHeader = c.req.header('Range');
    if (rangeHeader) {
      const info = await deps.storage.head(key);
      if (!info) throw new AppError('not_found', 'Not found');
      const range = resolveRange(rangeHeader, info.size);
      if (range.kind === 'unsatisfiable') {
        return new Response(null, {
          status: 416,
          headers: {
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store',
            'Content-Range': `bytes */${info.size}`,
          },
        });
      }
      if (range.kind === 'partial') {
        const part = await deps.storage.get(key, {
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

    const object = await deps.storage.get(key);
    if (!object) throw new AppError('not_found', 'Not found');
    return new Response(object.body, {
      headers: { ...headers, 'Content-Length': String(object.size) },
    });
  });

  return app;
}
