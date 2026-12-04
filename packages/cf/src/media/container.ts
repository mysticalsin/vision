import { Container } from '@cloudflare/containers';
import {
  AppError,
  MEDIA_TOKEN_TTL_MS,
  signMediaToken,
  type Clock,
  type MediaJobs,
  type MediaJobStatus,
} from '@vision/core';

/** What the container class reads from the Worker env. */
export interface VisionMediaEnv {
  MEDIA_SECRET: string;
  /** Callback origin. When set, the container refuses a job aimed at any other origin. */
  APP_ORIGIN?: string;
}

/** Process env for one container instance. The token-signing secret is not included. */
export function containerProcessEnv(env: VisionMediaEnv): Record<string, string> {
  const vars: Record<string, string> = { MEDIA_SECRET: env.MEDIA_SECRET };
  const origin = env.APP_ORIGIN?.trim();
  if (origin) vars.MEDIA_STORAGE_ORIGINS = origin;
  return vars;
}

/**
 * The media container (services/media): ffmpeg, keyframes, OCR. One instance per job (the Worker addresses
 * it by job id) and it sleeps after 15 minutes without requests. The service refuses to start without
 * MEDIA_SECRET, so that secret is passed to the container process. When APP_ORIGIN is set it is passed
 * too, as the only storage origin the job may call. The token-signing secret stays in the Worker.
 */
export class VisionMedia extends Container<VisionMediaEnv> {
  override defaultPort = 8080;
  override sleepAfter = '15m';

  constructor(ctx: ConstructorParameters<typeof Container>[0], env: VisionMediaEnv) {
    super(ctx, env);
    this.envVars = containerProcessEnv(env);
  }
}

/** Number of reusable warm container slots matching wrangler.jsonc `max_instances`. */
export const DEFAULT_CONTAINER_POOL_SIZE = 3;

export interface ContainerMediaJobsOptions {
  /** Authenticates the Worker to the container (`X-Media-Secret`). The container knows it. */
  mediaSecret: string;
  /** Signs the storage tokens. Worker-only: must never reach the container. */
  tokenSecret: string;
  /** Origin the container calls back for `/internal/storage/*` and `/internal/media/callback`. */
  appOrigin: string;
  clock: Clock;
  /** Fixed warm container slot count (defaults to 3). */
  poolSize?: number;
}

/** A status poll must not hang on a container that is still booting. */
const STATUS_TIMEOUT_MS = 5000;
const MAX_ERROR_LENGTH = 500;
const STATES: ReadonlySet<string> = new Set(['running', 'done', 'failed', 'unknown']);

/** Deterministic slot ordering for a job id so retries prefer the same container first. */
function slotOffset(jobId: string, poolSize: number): number {
  let hash = 2166136261;
  for (let i = 0; i < jobId.length; i++) {
    hash ^= jobId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % poolSize;
}

function slotName(index: number): string {
  return `media-slot-${index}`;
}

/** The MediaJobs port over Cloudflare Containers. Reuses warm pooled instances and never leaks secrets. */
export class ContainerMediaJobs implements MediaJobs {
  private readonly poolSize: number;

  constructor(
    private readonly namespace: DurableObjectNamespace<VisionMedia>,
    private readonly options: ContainerMediaJobsOptions,
  ) {
    this.poolSize = Math.max(1, options.poolSize ?? DEFAULT_CONTAINER_POOL_SIZE);
  }

  async start(job: {
    jobId: string;
    versionId: string;
    sourceKey: string;
    outputPrefix: string;
    runId?: string;
  }): Promise<void> {
    const { mediaSecret, tokenSecret, appOrigin, clock } = this.options;
    const token = await signMediaToken(
      {
        prefix: job.outputPrefix,
        sourceKey: job.sourceKey,
        exp: clock.now() + MEDIA_TOKEN_TTL_MS,
        ...(job.runId !== undefined ? { runId: job.runId } : {}),
      },
      tokenSecret,
    );
    const body = JSON.stringify({
      jobId: job.jobId,
      versionId: job.versionId,
      sourceKey: job.sourceKey,
      outputPrefix: job.outputPrefix,
      storageBaseUrl: appOrigin,
      token,
      ...(job.runId !== undefined ? { runId: job.runId } : {}),
    });

    const slots = await this.orderedSlotsForStart(job.jobId);
    let sawConflict = false;
    let lastError: Error | null = null;

    for (const name of slots) {
      let res: Response;
      try {
        res = await this.container(name).fetch(
          new Request('http://media/jobs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Media-Secret': mediaSecret },
            body,
          }),
        );
      } catch {
        lastError = new Error('media container unreachable');
        continue;
      }
      await res.body?.cancel();
      if (res.status === 202) return;
      if (res.status === 409) {
        sawConflict = true;
        continue;
      }
      throw new Error(`media container rejected the job (HTTP ${res.status})`);
    }

    if (sawConflict) throw new AppError('conflict', 'The media container is busy');
    throw lastError ?? new Error('media container unreachable');
  }

  async status(jobId: string): Promise<MediaJobStatus> {
    const names = this.slotNames(jobId);
    const checks = await Promise.all(names.map((name) => this.statusOnSlot(name, jobId)));
    // Priority: done > running > failed > unknown (a retry accepted by a different slot must not
    // be shadowed by an older failed entry still sitting in another warm slot's history).
    for (const state of ['done', 'running', 'failed'] as const) {
      const found = checks.find((c) => c.state === state);
      if (found) return found;
    }
    return { state: 'unknown' };
  }

  private slotNames(jobId: string): string[] {
    const start = slotOffset(jobId, this.poolSize);
    return Array.from({ length: this.poolSize }, (_, i) => slotName((start + i) % this.poolSize));
  }

  /** Orders slots so already-warm running/healthy containers are tried before cold slots. */
  private async orderedSlotsForStart(jobId: string): Promise<string[]> {
    const names = this.slotNames(jobId);
    if (names.length === 1) return names;
    const states = await Promise.all(
      names.map(async (name) => {
        try {
          const { status } = await this.container(name).getState();
          return status === 'running' || status === 'healthy';
        } catch {
          return false;
        }
      }),
    );
    const warm: string[] = [];
    const cold: string[] = [];
    names.forEach((name, idx) => {
      if (states[idx]) warm.push(name);
      else cold.push(name);
    });
    return [...warm, ...cold];
  }

  private async statusOnSlot(name: string, jobId: string): Promise<MediaJobStatus> {
    const stub = this.container(name);
    let res: Response;
    try {
      // getState does not start the container: polling must never boot (and bill) one.
      const { status } = await stub.getState();
      if (status !== 'running' && status !== 'healthy') return { state: 'unknown' };
      res = await stub.fetch(
        new Request(`http://media/jobs/${encodeURIComponent(jobId)}`, {
          headers: { 'X-Media-Secret': this.options.mediaSecret },
          signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
        }),
      );
    } catch {
      return { state: 'unknown' }; // no instance, still booting, unreachable
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel();
      // Not transient: Worker and container disagree on MEDIA_SECRET. Do not hide it as "unknown".
      throw new Error(`media container rejected the secret (HTTP ${res.status})`);
    }
    if (res.status !== 200) {
      await res.body?.cancel();
      return { state: 'unknown' };
    }
    try {
      return parseStatus(await res.json());
    } catch {
      return { state: 'unknown' };
    }
  }

  private container(name: string) {
    return this.namespace.getByName(name);
  }
}

function parseStatus(value: unknown): MediaJobStatus {
  if (typeof value !== 'object' || value === null) return { state: 'unknown' };
  const { state, phase, error } = value as Record<string, unknown>;
  if (typeof state !== 'string' || !STATES.has(state)) return { state: 'unknown' };
  return {
    state: state as MediaJobStatus['state'],
    ...(typeof phase === 'string' ? { phase } : {}),
    ...(typeof error === 'string' ? { error: error.slice(0, MAX_ERROR_LENGTH) } : {}),
  };
}
