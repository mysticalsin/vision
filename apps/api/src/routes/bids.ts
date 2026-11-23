import { AppError, BID_PATHS, bidAccess } from '@vision/core';
import { Hono } from 'hono';
import { requireUser, currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';

/** The bid pipeline. Present only for people who hold `bid`; each path then needs its own section. */
export function bidRoutes(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('/api/bids', requireUser);
  app.use('/api/bids/*', requireUser);
  app.use('/api/bids', async (c, next) => {
    const decision = bidAccess(currentUser(c).sections, c.req.path);
    if (decision === 'not_found') throw new AppError('not_found', 'Not found');
    if (decision === 'forbidden') throw new AppError('forbidden', 'Forbidden');
    await next();
  });
  app.use('/api/bids/*', async (c, next) => {
    const decision = bidAccess(currentUser(c).sections, c.req.path);
    if (decision === 'not_found') throw new AppError('not_found', 'Not found');
    if (decision === 'forbidden') throw new AppError('forbidden', 'Forbidden');
    await next();
  });
  for (const path of BID_PATHS) {
    app.get(path, (c) => c.json({ ok: true }));
  }
  return app;
}
