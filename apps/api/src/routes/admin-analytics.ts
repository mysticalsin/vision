import { AnalyticsQuery, assertCan } from '@vision/core';
import { adminAnalytics } from '@vision/db';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { parseQuery } from '../validate.js';

const DAY_MS = 86_400_000;

/** Organisation-wide viewing figures for the admin analytics screen. */
export function adminAnalyticsRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock } = deps;

  app.get('/api/admin/analytics', async (c) => {
    assertCan(currentUser(c), 'audit.read');
    const { days } = parseQuery(c, AnalyticsQuery);
    const now = clock.now();
    // `since` is this many 24-hour days before the request. Viewers and forwards are first
    // verifications in that span. `now` ends the window (both ends included, as the page shows them)
    // and is the same clock reading the active-screening snapshot uses.
    const since = now - days * DAY_MS;
    const data = await adminAnalytics.globalAnalytics(db, { since, now });
    c.header('Cache-Control', 'private, no-store');
    return c.json({ days, since, now, ...data });
  });

  return app;
}
