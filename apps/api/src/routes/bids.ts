import { AppError, BID_PATHS, bidAccess } from '@vision/core';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';
import { requireUser, currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { mountBidAnswerRoutes } from './bid-answers.js';
import { mountBidDraftRoutes } from './bid-draft.js';
import { mountBidModelRoutes } from './bid-model.js';
import { mountFactRoutes } from './facts.js';

/** The bid pipeline. Present only for people who hold `bid`; each path then needs its own section. */
export function bidRoutes(deps: AppDeps): Hono<AppEnv> {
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
  mountFactRoutes(app, deps);
  mountBidDraftRoutes(app, deps);
  mountBidAnswerRoutes(app, deps);
  mountBidModelRoutes(app, deps);
  for (const path of BID_PATHS) {
    if (path === '/api/bids') continue;
    app.get(path, (c) => c.json({ ok: true }));
  }
  return app;
}
