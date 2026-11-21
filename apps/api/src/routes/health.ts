import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import type { AppEnv } from '../types.js';

/** Live check that the Worker can reach D1. No auth, no versions, ids or secrets in the response. */
export function healthRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/api/health', async (c) => {
    try {
      await deps.db.run(sql`SELECT 1`);
      return c.json({ ok: true, db: 'ok' });
    } catch {
      return c.json({ ok: false, db: 'error' }, 503);
    }
  });

  return app;
}