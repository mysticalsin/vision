import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AppDeps } from './deps.js';
import { requestContext } from './middleware/context.js';
import { csrf } from './middleware/csrf.js';
import { requireAdmin } from './middleware/auth.js';
import { jsonNotFound, onError } from './middleware/errors.js';
import { loadSession } from './middleware/session.js';
import { createSecurityHeaders } from './middleware/security-headers.js';
import { isApiPath, isAssetPath, isInternalPath, isPlayPath } from './paths.js';
import { adminAnalysisRoutes } from './routes/admin-analysis.js';
import { adminAnalyticsRoutes } from './routes/admin-analytics.js';
import { adminDocumentRoutes } from './routes/admin-documents.js';
import { adminPrivacyRoutes } from './routes/admin-privacy.js';
import { adminPrivacySecurityRoutes } from './routes/admin-privacy-security.js';
import { adminConnectionRoutes } from './routes/admin-connections.js';
import { adminKnowledgeRoutes } from './routes/admin-knowledge.js';
import { adminReviewRoutes } from './routes/admin-review.js';
import { adminSettingsRoutes } from './routes/admin-settings.js';
import { adminSourceRoutes } from './routes/admin-sources.js';
import { adminTaxonomyRoutes } from './routes/admin-taxonomy.js';
import { adminUploadRoutes } from './routes/admin-uploads.js';
import { adminAccessRoutes } from './routes/admin-access.js';
import { adminUserRoutes } from './routes/admin-users.js';
import { adminVideoRoutes } from './routes/admin-videos.js';
import { bidRoutes } from './routes/bids.js';
import { authRoutes } from './routes/auth.js';
import { devRoutes } from './routes/dev.js';
import { healthRoutes } from './routes/health.js';
import { internalStorageRoutes } from './routes/internal-storage.js';
import { landingFactoryRoutes } from './routes/landing-factory.js';
import { landingOpenRoutes } from './routes/landing-opens.js';
import { landingPageRoutes } from './routes/landing-pages.js';
import { libraryRoutes } from './routes/library.js';
import { notificationRoutes } from './routes/notifications.js';
import { playbackRoutes } from './routes/playback.js';
import { documentRoutes } from './routes/documents.js';
import { publicDocumentRoutes } from './routes/public-documents.js';
import { publicShareRoutes } from './routes/public-share.js';
import { shareRoutes } from './routes/shares.js';
import type { AppEnv } from './types.js';

/**
 * Every JSON body this API reads is a few KB (the largest, a screening with 50 recipients and a long message, is
 * under 20 KB). Anything bigger is refused before it is parsed, whoever sends it: the public routes would otherwise
 * parse whatever an anonymous client posts. Upload parts stream under their own exact limit, and direct-upload
 * completion can carry up to 1,280 part ETags for a 10 GiB file.
 * A knowledge upload carries its own size cap inside the route, after the per-user budget, so a denied
 * upload does not buffer the body.
 */
export const MAX_JSON_BODY_BYTES = 64 * 1024;
const UPLOAD_PART_PATH = /^\/api\/admin\/uploads\/[^/]+\/parts\/[^/]+$/;
const DOCUMENT_PART_PATH = /^\/api\/documents\/[^/]+\/parts\/[^/]+$/;
const UPLOAD_COMPLETE_PATH = /^\/api\/admin\/uploads\/[^/]+\/complete$/;
const UPLOAD_COMPLETE_BODY_BYTES = 512 * 1024;
const KNOWLEDGE_UPLOAD_PATH = '/api/admin/knowledge/items';
const LANDING_GENERATE_PATH = '/api/landing-pages/studio/generate';
const BID_ASSET_PATH = /^\/api\/bids\/[0-9A-HJKMNP-TV-Z]{26}\/assets$/;
const KNOWLEDGE_BODY_BYTES = 25 * 1024 * 1024 + 64 * 1024;
const ASSET_BODY_BYTES = 8 * 1024 * 1024 + 64 * 1024;
const jsonBodyLimit = bodyLimit({
  maxSize: MAX_JSON_BODY_BYTES,
  onError: (c) =>
    c.json({ error: { code: 'payload_too_large', message: 'Request body is too large' } }, 413),
});
const uploadCompleteBodyLimit = bodyLimit({
  maxSize: UPLOAD_COMPLETE_BODY_BYTES,
  onError: (c) =>
    c.json({ error: { code: 'payload_too_large', message: 'Request body is too large' } }, 413),
});
const knowledgeBodyLimit = bodyLimit({
  maxSize: KNOWLEDGE_BODY_BYTES,
  onError: (c) => c.json({ error: { code: 'validation', message: 'That file is too large' } }, 400),
});
const assetBodyLimit = bodyLimit({
  maxSize: ASSET_BODY_BYTES,
  onError: (c) => c.json({ error: { code: 'validation', message: 'That file is too large' } }, 400),
});

/** A missing hashed file comes back as the page (status 200, HTML) or as a 404 page. Neither may be cached or executed. */
function isPageFallback(asset: Response): boolean {
  if (asset.status === 404) return true;
  return (asset.headers.get('content-type') ?? '').toLowerCase().includes('text/html');
}

export interface AppOptions {
  /** Serves the SPA and other static files for non-API GET/HEAD requests (the Worker's ASSETS binding). */
  assets?: (request: Request) => Promise<Response>;
}

/** Builds the Hono app. Platform-independent: everything it needs arrives through `deps` and `options`. */
export function createApp(deps: AppDeps, options: AppOptions = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use('*', createSecurityHeaders(deps.directUpload?.origin));
  app.use('*', requestContext);
  app.use('*', csrf);
  app.use('/api/*', (c, next) => {
    if (c.req.method === 'PUT' && UPLOAD_PART_PATH.test(c.req.path)) return next();
    if (c.req.method === 'PUT' && DOCUMENT_PART_PATH.test(c.req.path)) return next();
    if (c.req.method === 'POST' && UPLOAD_COMPLETE_PATH.test(c.req.path)) {
      return uploadCompleteBodyLimit(c, next);
    }
    // The knowledge upload route applies its size cap after the per-user upload budget.
    if (c.req.method === 'POST' && c.req.path === KNOWLEDGE_UPLOAD_PATH) return next();
    if (
      c.req.method === 'POST' &&
      (c.req.path === '/api/bids' || c.req.path === LANDING_GENERATE_PATH)
    ) {
      return knowledgeBodyLimit(c, next);
    }
    if (c.req.method === 'POST' && BID_ASSET_PATH.test(c.req.path)) return assetBodyLimit(c, next);
    return jsonBodyLimit(c, next);
  });
  const session = loadSession(deps);
  app.use('/api/*', (c, next) => (isPlayPath(c.req.path) ? next() : session(c, next)));
  // Every admin route, present and future, requires the admin role before its handler runs.
  app.use('/api/admin/*', requireAdmin);
  app.onError(onError);

  app.route('/', healthRoutes(deps));
  app.route('/', authRoutes(deps));
  app.route('/', adminUploadRoutes(deps));
  app.route('/', adminSourceRoutes(deps));
  app.route('/', adminVideoRoutes(deps));
  app.route('/', adminReviewRoutes(deps));
  app.route('/', adminAnalysisRoutes(deps));
  app.route('/', adminAnalyticsRoutes(deps));
  app.route('/', adminTaxonomyRoutes(deps));
  app.route('/', adminUserRoutes(deps));
  app.route('/', adminAccessRoutes(deps));
  app.route('/', bidRoutes(deps));
  app.route('/', adminSettingsRoutes(deps));
  app.route('/', adminConnectionRoutes(deps));
  app.route('/', adminKnowledgeRoutes(deps));
  app.route('/', adminDocumentRoutes(deps));
  app.route('/', adminPrivacySecurityRoutes(deps));
  app.route('/', adminPrivacyRoutes(deps));
  app.route('/', libraryRoutes(deps));
  app.route('/', shareRoutes(deps));
  app.route('/', documentRoutes(deps));
  app.route('/', publicDocumentRoutes(deps));
  app.route('/', notificationRoutes(deps));
  app.route('/', playbackRoutes(deps));
  app.route('/', publicShareRoutes(deps));
  app.route('/', landingOpenRoutes(deps));
  app.route('/', landingFactoryRoutes(deps));
  app.route('/', landingPageRoutes(deps));
  app.route('/', internalStorageRoutes(deps));
  if (deps.config.environment === 'development' || deps.config.environment === 'e2e') {
    app.route('/', devRoutes(deps));
  }

  app.notFound(async (c) => {
    const isStaticRequest =
      !isApiPath(c.req.path) &&
      !isInternalPath(c.req.path) &&
      (c.req.method === 'GET' || c.req.method === 'HEAD');
    if (!(options.assets && isStaticRequest)) return jsonNotFound(c);
    const asset = await options.assets(c.req.raw);
    // The asset host answers a missing hashed file with the page, so the browser tries to run HTML as a script.
    if (isAssetPath(c.req.path) && isPageFallback(asset)) {
      return c.text('Not found', 404, { 'Cache-Control': 'no-store' });
    }
    return asset;
  });

  return app;
}
