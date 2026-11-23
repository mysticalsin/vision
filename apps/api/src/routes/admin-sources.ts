import { AppError, assertCan } from '@vision/core';
import { auditFor } from '../admin-audit.js';
import { recordAudit, sourceFiles } from '@vision/db';
import { Hono } from 'hono';
import { attachmentDisposition } from '../content-disposition.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam } from '../validate.js';

/** Admin-only access to raw/source files. */
export function adminSourceRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/api/admin/sources/:id/download', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'source.read');
    const source = await sourceFiles.findById(deps.db, idParam(c, 'id'));
    if (!source) throw new AppError('not_found', 'Source file not found');
    const object = await deps.storage.get(source.key);
    if (!object) throw new AppError('not_found', 'Source file not found');

    // Audited before any byte is sent: no record, no download.
    await recordAudit(deps.db, {
      actorType: 'user',
      actorId: user.id,
      action: 'source.download',
      targetType: 'source_file',
      targetId: source.id,
      metadata: { videoId: source.videoId, size: object.size, contentType: object.contentType },
      ipPrefix: c.var.ipPrefix,
      at: deps.clock.now(),
    });

    return new Response(object.body, {
      headers: {
        // Always a download: the stored type is whatever the uploader declared and must never be echoed back.
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(object.size),
        'Content-Disposition': attachmentDisposition(source.name),
        'Cache-Control': 'private, no-store',
      },
    });
  });

  app.delete('/api/admin/sources/:id', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'source.write');
    const source = await sourceFiles.findById(deps.db, idParam(c, 'id'));
    if (!source) throw new AppError('not_found', 'Source file not found');
    const at = deps.clock.now();
    // The row and its audit entry go together; the stored file goes after. A failure in between leaves an
    // unreferenced object, never a row that points at nothing. The filename stays out of the audit entry.
    const removed = await sourceFiles.remove(
      deps.db,
      source.id,
      auditFor(deps, c, {
        action: 'source.delete',
        targetType: 'source_file',
        targetId: source.id,
        metadata: { videoId: source.videoId, size: source.size },
        at,
      }),
    );
    if (!removed) throw new AppError('not_found', 'Source file not found');
    try {
      await deps.storage.delete(source.key);
    } catch (err) {
      // The row and its audit entry are committed: the file is orphaned, the delete is not undone. The storage key
      // carries the filename, which stays out of logs, so the source id identifies it.
      console.warn(
        'source file object not deleted:',
        source.id,
        err instanceof Error ? err.name : 'unknown',
      );
    }
    return c.body(null, 204);
  });

  return app;
}
