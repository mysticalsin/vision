import {
  CloudflareAccessVerifier,
  CloudflareWorkflow,
  ContainerMediaJobs,
  createMailer,
  mailerDepsForEnv,
  FakeAi,
  FakeDecisionModel,
  FakeExtractionModel,
  FakeMcpTransport,
  FakeMediaJobs,
  FetchMcpTransport,
  HttpKevDecisionModel,
  MemorySearchIndex,
  ProcessVideoWorkflowBase,
  R2DirectUploadSigner,
  R2Storage,
  VectorizeSearchIndex,
  WorkersAi,
  WorkersAiDecisionModel,
  WorkersAiExtractionModel,
} from '@vision/cf';
import { RetentionAuditError, retentionPurgeMode, retentionSkipReason } from '@vision/core';
import type {
  Ai,
  Clock,
  DecisionModel,
  ExtractionModel,
  McpTransport,
  MediaJobs,
  PipelineDeps,
  SearchIndex,
  Storage,
} from '@vision/core';
import {
  createDb,
  createOtpStore,
  createPipelineStore,
  createRetentionStore,
  createRateLimiter,
  createSessionStore,
  privacy,
} from '@vision/db';
import type { Hono } from 'hono';
import { createApp } from './app.js';
import { loadConfig, type AppConfig } from './config.js';
import { systemClock } from './deps.js';
import { httpsRedirect } from './https.js';
import type { Env } from './env.js';
import { readLandingAsset, readLandingMark } from './routes/landing-pages.js';
import { runScheduled } from './scheduled.js';
import { recomputeAll, type RecomputeSummary } from './access-scope.js';
import type { AppEnv } from './types.js';

export { VisionMedia } from '@vision/cf';

function createMedia(env: Env, config: AppConfig, storage: Storage, clock: Clock): MediaJobs {
  if (config.mediaProvider === 'fake') return new FakeMediaJobs(storage);
  if (!env.MEDIA) throw new Error('MEDIA_PROVIDER=container needs the MEDIA container binding');
  return new ContainerMediaJobs(env.MEDIA, {
    mediaSecret: config.secrets.mediaSecret,
    tokenSecret: config.secrets.mediaTokenSecret,
    appOrigin: config.appOrigin,
    clock,
  });
}

function createMcp(config: AppConfig): McpTransport {
  if (config.environment === 'development' || config.environment === 'e2e')
    return new FakeMcpTransport();
  return new FetchMcpTransport();
}

function createAi(env: Env, config: AppConfig): Ai {
  if (config.aiProvider === 'fake') return new FakeAi();
  if (!env.AI) throw new Error('AI_PROVIDER=workers-ai needs the AI binding');
  return new WorkersAi(env.AI);
}

function createDecision(env: Env, config: AppConfig): DecisionModel | undefined {
  if (config.decision.provider === 'off') return undefined;
  if (config.decision.provider === 'fake') return new FakeDecisionModel();
  if (config.decision.provider === 'kev') {
    return new HttpKevDecisionModel({
      endpoint: config.decision.endpoint,
      model: config.decision.model,
      ...(config.decision.apiKey ? { apiKey: config.decision.apiKey } : {}),
    });
  }
  if (!env.AI) throw new Error('DECISION_PROVIDER=workers-ai needs the AI binding');
  return new WorkersAiDecisionModel(env.AI);
}

function createExtraction(env: Env, config: AppConfig): ExtractionModel | undefined {
  if (config.extractionProvider === 'off') return undefined;
  if (config.extractionProvider === 'fake') return new FakeExtractionModel();
  if (!env.AI) throw new Error('EXTRACTION_PROVIDER=workers-ai needs the AI binding');
  return new WorkersAiExtractionModel(env.AI);
}

/** The platform pieces the API and the processing workflow share. Throws on missing or invalid config. */
function createPlatform(env: Env) {
  const config = loadConfig(env);
  const db = createDb(env.DB);
  const clock = systemClock;
  const storage = new R2Storage(env.BUCKET);
  return { config, db, clock, storage };
}

// Without a VECTORS binding (dev, e2e) vectors live in memory for as long as the isolate does.
const memorySearchIndex = new MemorySearchIndex();

function createSearch(env: Env, config: AppConfig): SearchIndex {
  if (env.VECTORS) return new VectorizeSearchIndex(env.VECTORS);
  if (config.environment === 'production') {
    throw new Error('ENVIRONMENT=production needs the VECTORS (Vectorize) binding');
  }
  return memorySearchIndex;
}

/** The video processing workflow: core's pipeline, wired to this Worker's bindings. */
export class ProcessVideoWorkflow extends ProcessVideoWorkflowBase<Env> {
  protected createDeps(env: Env): PipelineDeps {
    const { config, db, clock, storage } = createPlatform(env);
    const decision = createDecision(env, config);
    const extraction = createExtraction(env, config);
    return {
      clock,
      storage,
      media: createMedia(env, config, storage, clock),
      ai: createAi(env, config),
      ...(decision ? { decision } : {}),
      ...(extraction ? { extraction } : {}),
      search: createSearch(env, config),
      store: createPipelineStore(db),
      mediaProvider: config.mediaProvider,
      log: (event, data) => console.error(event, JSON.stringify(data)),
    };
  }
}

function buildApp(env: Env): Hono<AppEnv> {
  const { config, db, clock, storage } = createPlatform(env);
  return createApp(
    {
      db,
      clock,
      config,
      mailer: createMailer(config.mailer, mailerDepsForEnv(config.mailer, { db, clock }, env)),
      rateLimiter: createRateLimiter(db, clock),
      otpStore: createOtpStore(db),
      sessionStore: createSessionStore(db),
      storage,
      ...(config.directUpload
        ? { directUpload: new R2DirectUploadSigner({ ...config.directUpload, clock }) }
        : {}),
      workflow: new CloudflareWorkflow(env.PROCESS_VIDEO),
      media: createMedia(env, config, storage, clock),
      ai: createAi(env, config),
      search: createSearch(env, config),
      mcp: createMcp(config),
      ...(env.RETENTION_PURGE !== undefined ? { retentionPurge: env.RETENTION_PURGE } : {}),
      landingMark: () => readLandingMark((url) => env.ASSETS.fetch(url)),
      landingAsset: (path) => readLandingAsset((url) => env.ASSETS.fetch(url), path),
      ...(config.auth.provider === 'cloudflare-access'
        ? {
            accessVerifier: new CloudflareAccessVerifier({
              teamDomain: config.auth.teamDomain,
              clock,
            }),
          }
        : {}),
    },
    { assets: (request) => env.ASSETS.fetch(request) },
  );
}

let cached: { env: Env; app: Hono<AppEnv> } | undefined;

function logRecompute(summary: RecomputeSummary): void {
  if (summary.failed === 0) return;
  console.error(
    'scope.recompute_failed',
    JSON.stringify({ failed: summary.failed, errors: summary.errors }),
  );
}

function appFor(env: Env): Hono<AppEnv> {
  if (cached?.env !== env) cached = { env, app: buildApp(env) };
  return cached.app;
}

export default {
  fetch: (request, env, ctx) =>
    httpsRedirect(request, env.ENVIRONMENT) ?? appFor(env).fetch(request, env, ctx),

  // Daily cron (wrangler.jsonc). The handler returns the same promise it passes to
  // waitUntil, so the event stays open until the audit row is written.
  scheduled: (_controller, env, ctx) => {
    const { db, clock, storage } = createPlatform(env);
    const mode = retentionPurgeMode(env.RETENTION_PURGE);
    const run = (async () => {
      // Finished erase jobs are a list of who was erased. Drop them after their window even when the
      // retention kill switch is on. A purge failure must not skip retention.
      try {
        await privacy.purgeFinishedEraseJobs(db, clock.now());
      } catch (err) {
        console.error('privacy.purge_failed', err instanceof Error ? err.name : 'Error');
      }
      if (mode === 'off') {
        console.log(
          'retention.skipped',
          JSON.stringify({ reason: retentionSkipReason(env.RETENTION_PURGE) }),
        );
      } else {
        const dryRun = mode === 'dry-run';
        try {
          await runScheduled(
            {
              store: createRetentionStore(db, { dryRun }),
              ...(dryRun ? {} : { storage }),
              dryRun,
              log: (event, data) => {
                const write =
                  event === 'retention.audit_failed'
                    ? console.error
                    : event === 'retention.uploadAbortFailed'
                      ? console.warn
                      : console.log;
                write(event, JSON.stringify(data));
              },
            },
            clock,
          );
        } catch (err) {
          if (err instanceof RetentionAuditError) {
            logRecompute(await recomputeAll({ db, clock }));
            throw err;
          }
          throw err;
        }
      }
      logRecompute(await recomputeAll({ db, clock }));
    })();
    ctx.waitUntil(run);
    return run;
  },
} satisfies ExportedHandler<Env>;
