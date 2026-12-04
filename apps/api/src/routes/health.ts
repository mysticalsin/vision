import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import type { AppEnv } from '../types.js';

const ERROR_CLASS = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function errorClassOf(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  return ERROR_CLASS.test(name) ? name : 'Error';
}

/** Live check that the Worker can reach D1. No auth, no versions, ids or secrets in the response. */
export function healthRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/api/health', async (c) => {
    try {
      await deps.db.run(sql`SELECT 1`);
      return c.json({ ok: true, db: 'ok' });
    } catch (err) {
      console.error('health.db_failed', JSON.stringify({ error: errorClassOf(err) }));
      return c.json({ ok: false, db: 'error' }, 503, { 'Cache-Control': 'no-store' });
    }
  });

  return app;
}
