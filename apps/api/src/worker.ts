import {
  CloudflareAccessVerifier,
  CloudflareWorkflow,
  ContainerMediaJobs,
  createMailer,
  FakeAi,
  FakeMediaJobs,
  MemorySearchIndex,
  ProcessVideoWorkflowBase,
  R2Storage,
  VectorizeSearchIndex,
  WorkersAi,
} from '@vision/cf';
import {
  runQuestionPurge,
  type Ai,
  type Clock,
  type MediaJobs,
  type PipelineDeps,
  type SearchIndex,
  type Storage,
} from '@vision/core';
import {
  createDb,
  createOtpStore,
  createPipelineStore,
  createQuestionPurgeStore,
  createRateLimiter,
  createRetentionStore,
  createSessionStore,
} from '@vision/db';
import type { Hono } from 'hono';
import { createApp } from './app.js';
import { loadConfig, type AppConfig } from './config.js';
import { systemClock } from './deps.js';
import { httpsRedirect } from './https.js';
import type { Env } from './env.js';
import { runScheduled } from './scheduled.js';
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

function createAi(env: Env, config: AppConfig): Ai {
  if (config.aiProvider === 'fake') return new FakeAi();
  if (!env.AI) throw new Error('AI_PROVIDER=workers-ai needs the AI binding');
  return new WorkersAi(env.AI);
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
    return {
      clock,
      storage,
      media: createMedia(env, config, storage, clock),
      ai: createAi(env, config),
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
      mailer: createMailer(config.mailer, { db, clock }),
      rateLimiter: createRateLimiter(db, clock),
      otpStore: createOtpStore(db),
      sessionStore: createSessionStore(db),
      storage,
      workflow: new CloudflareWorkflow(env.PROCESS_VIDEO),
      media: createMedia(env, config, storage, clock),
      ai: createAi(env, config),
      search: createSearch(env, config),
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

function appFor(env: Env): Hono<AppEnv> {
  if (cached?.env !== env) cached = { env, app: buildApp(env) };
  return cached.app;
}

export default {
  fetch: (request, env, ctx) =>
    httpsRedirect(request, env.ENVIRONMENT) ?? appFor(env).fetch(request, env, ctx),

  // Daily cron (wrangler.jsonc): purges data past retention, including buyer questions. The run outlives the handler via waitUntil.
  scheduled: (_controller, env, ctx) => {
    const { db, clock, storage } = createPlatform(env);
    const now = clock.now();
    ctx.waitUntil(
      (async () => {
        const retention = runScheduled(
          {
            store: createRetentionStore(db),
            storage,
            log: (event, data) => console.log(event, JSON.stringify(data)),
          },
          { now: () => now },
        );
        const questions = runQuestionPurge(createQuestionPurgeStore(db), now)
          .then((result) => {
            console.log('questions.purge', JSON.stringify(result));
            return result;
          })
          .catch((err: unknown) => {
            console.log(
              'questions.purge_failed',
              JSON.stringify({ error: err instanceof Error ? err.name : typeof err }),
            );
            throw err;
          });
        const [kept, purged] = await Promise.allSettled([retention, questions]);
        if (kept.status === 'rejected') throw kept.reason;
        if (purged.status === 'rejected') throw purged.reason;
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
