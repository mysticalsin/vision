/**
 * Playback grants for hls.js.
 *
 * Every manifest and segment URL carries a short-lived grant (`/api/play/{grant}/...`). The grant is replaced
 * before it runs out, and the loader below rewrites the grant segment of each request to the current one, so
 * playback carries on without the viewer noticing. A request refused with 403 (the grant ran out anyway: a
 * sleeping tab, a skewed clock) refreshes the grant once and is retried once. When that refresh is refused,
 * the loader reports `GRANT_REFRESH_CLOSED` so the player stops instead of asking again. A second 403 means
 * the new grant was accepted and the bytes were still refused, so the error is marked `PLAYBACK_BLOCKED`.
 */

import { ApiError } from '@/lib/api';

export interface Grant {
  grant: string;
  /** Epoch milliseconds. */
  exp: number;
  /** The server's clock (epoch ms) when it issued the grant. Refresh timing uses it, so a wrong device clock cannot skew it. */
  now?: number;
  /** `/api/play/{grant}/`; the master playlist is `${base}master.m3u8`. */
  base: string;
}

export interface GrantSource {
  /** `native` asks for a grant that outlives the whole video: a native HLS player cannot refresh one. */
  getGrant(options?: { native?: boolean }): Promise<Grant>;
}

/**
 * `text` on a loader error when the segment was refused and the replacement grant was refused too.
 * hls.js otherwise treats the fragment error as recoverable and loads it again.
 */
export const GRANT_REFRESH_CLOSED = 'grant-refresh-closed';

/** Normal grants are refreshed this long before they expire. */
export const REFRESH_LEAD_MS = 60_000;
/** A grant that lives under this long is refreshed at 25% of its lifetime before expiry instead. */
export const SHORT_GRANT_MS = 120_000;
/** The smallest wait before a refresh, so a skewed clock can never spin a request loop. */
const MIN_DELAY_MS = 1_000;
/** A grant that is already expired when it arrives is replaced after this, doubling up to the cap. */
const EXPIRED_BACKOFF_MS = 5_000;
const EXPIRED_BACKOFF_MAX_MS = 60_000;
/** A failed scheduled refresh is retried this often until the grant runs out. */
const RETRY_MS = 5_000;

/**
 * `text` on a loader error after a 403 was retried with a fresh grant and refused again.
 * The player shows that playback has stopped. It is not an expired grant.
 */
export const PLAYBACK_BLOCKED = 'playback-blocked';

const GRANT_SEGMENT = /\/api\/play\/[^/?#]+\//;

/** Points a playback URL at `grant`. Other URLs are returned unchanged. */
export function swapGrant(url: string, grant: string): string {
  return url.replace(GRANT_SEGMENT, `/api/play/${grant}/`);
}

/** Milliseconds from `now` until `exp`'s grant should be replaced: exp - 60 s, or exp - 25% under two minutes. */
export function refreshDelayMs(exp: number, now: number): number {
  const lifetime = exp - now;
  const lead = lifetime < SHORT_GRANT_MS ? lifetime * 0.25 : REFRESH_LEAD_MS;
  return Math.max(MIN_DELAY_MS, exp - lead - now);
}

export interface GrantManagerOptions {
  /** A native-HLS grant: it outlives the video, so it is requested as such and never refreshed. */
  native?: boolean;
  /** Called after a refresh brings in a new grant. */
  onRefresh?: (grant: Grant) => void;
}

export class GrantManager {
  private grant: Grant | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<Grant> | null = null;
  private dueAt: number | null = null;
  /** Local time the current grant arrived, and how long it had left then by the server's clock. */
  private receivedAt = 0;
  private lifetimeMs = 0;
  private expiredInARow = 0;
  private destroyed = false;

  constructor(
    private readonly source: GrantSource,
    private readonly options: GrantManagerOptions = {},
  ) {}

  /** The grant in use. Throws before `start()` has resolved. */
  get current(): Grant {
    if (!this.grant) throw new Error('GrantManager: start() has not completed');
    return this.grant;
  }

  /** Fetches the first grant and begins scheduling refreshes. */
  start(): Promise<Grant> {
    return this.refresh();
  }

  /** The URL with the current grant in it. */
  rewrite(url: string): string {
    return this.grant ? swapGrant(url, this.grant.grant) : url;
  }

  /**
   * Replaces the grant. Concurrent calls share one request. `stale` is the grant a failed request used: when the
   * current grant is already a different one, that request only needs a retry and no new grant is fetched.
   */
  refresh(stale?: string): Promise<Grant> {
    if (stale !== undefined && this.grant && this.grant.grant !== stale) {
      return Promise.resolve(this.grant);
    }
    this.inflight ??= this.source
      .getGrant(this.options.native === true ? { native: true } : undefined)
      .then((grant) => {
        this.grant = grant;
        this.inflight = null;
        this.receivedAt = Date.now();
        this.lifetimeMs = grant.exp - (grant.now ?? this.receivedAt);
        if (!this.destroyed) {
          if (this.lifetimeMs > 0) {
            this.expiredInARow = 0;
            this.schedule(refreshDelayMs(this.lifetimeMs, 0));
          } else {
            // Already expired on arrival (the server and its clock disagree with the grant): never loop, back
            // off and let a 403 on a request refresh it meanwhile.
            this.schedule(
              Math.min(EXPIRED_BACKOFF_MAX_MS, EXPIRED_BACKOFF_MS * 2 ** this.expiredInARow),
            );
            this.expiredInARow += 1;
          }
          this.options.onRefresh?.(grant);
        }
        return grant;
      })
      .catch((err: unknown) => {
        this.inflight = null;
        throw err;
      });
    return this.inflight;
  }

  /** Refreshes now when the scheduled time has passed (a hidden tab's timers run late). */
  refreshIfDue(): void {
    if (this.dueAt !== null && Date.now() >= this.dueAt) void this.refresh().catch(() => undefined);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delay: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.options.native === true) return;
    this.dueAt = Date.now() + delay;
    this.timer = setTimeout(() => {
      void this.refresh().catch(() => {
        // Keep trying while the grant is still good; after that a 403 on the next request refreshes it.
        const left = this.lifetimeMs - (Date.now() - this.receivedAt);
        if (!this.destroyed && left > 0) this.schedule(Math.min(RETRY_MS, left));
      });
    }, delay);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// hls.js loader
// ---------------------------------------------------------------------------------------------------------------

interface LoaderError {
  code: number;
  text: string;
}
interface LoaderContextLike {
  url: string;
}
interface LoaderCallbacksLike {
  onSuccess(...args: unknown[]): void;
  onError(error: LoaderError, context: unknown, networkDetails: unknown, stats: unknown): void;
  onTimeout(...args: unknown[]): void;
  onProgress?(...args: unknown[]): void;
  onAbort?(...args: unknown[]): void;
}

/** The part of hls.js's `Loader` interface this module relies on. */
export interface LoaderLike {
  stats: unknown;
  context: unknown;
  load(context: unknown, config: unknown, callbacks: unknown): void;
  abort(): void;
  destroy(): void;
}
export type LoaderClass = new (config: unknown) => LoaderLike;

/** A refused replacement grant. Other failures stay on the original segment error. */
function closedRefresh(err: unknown): LoaderError | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status !== 401 && err.status !== 403 && err.status !== 404 && err.status !== 410) {
    return null;
  }
  return { code: err.status, text: GRANT_REFRESH_CLOSED };
}

/**
 * Wraps hls.js's default loader (`Hls.DefaultConfig.loader`). Loaders are single use, so a retry runs on a new
 * instance of the wrapped class.
 */
export function createGrantLoader<Loader, Config = unknown>(
  manager: GrantManager,
  LoaderBase: new (config: Config) => Loader,
): new (config: Config) => Loader {
  const Base = LoaderBase as unknown as LoaderClass;
  const GrantLoader = class implements LoaderLike {
    context: unknown = null;
    private inner: LoaderLike;
    private aborted = false;

    constructor(private readonly hlsConfig: unknown) {
      this.inner = new Base(hlsConfig);
    }

    get stats(): unknown {
      return this.inner.stats;
    }

    load(context: LoaderContextLike, config: unknown, callbacks: LoaderCallbacksLike): void {
      this.context = context;
      const used = manager.current.grant;
      context.url = manager.rewrite(context.url);
      const call = (loader: LoaderLike, cb: LoaderCallbacksLike) =>
        loader.load(context, config, cb);

      let retried = false;
      const wrapped: LoaderCallbacksLike = {
        ...callbacks,
        onError: (error, ctx, details, stats) => {
          // The new grant was fetched and the same request was refused again. Refreshing once more
          // would only ask for another grant the server will still not serve bytes for.
          if (error.code === 403 && retried && !this.aborted) {
            callbacks.onError({ ...error, text: PLAYBACK_BLOCKED }, ctx, details, stats);
            return;
          }
          if (error.code !== 403 || retried || this.aborted) {
            callbacks.onError(error, ctx, details, stats);
            return;
          }
          retried = true;
          manager.refresh(used).then(
            () => {
              if (this.aborted) return;
              context.url = manager.rewrite(context.url);
              this.inner = new Base(this.hlsConfig);
              call(this.inner, wrapped);
            },
            (err: unknown) => {
              if (this.aborted) return;
              const closed = closedRefresh(err);
              callbacks.onError(closed ?? error, ctx, details, stats);
            },
          );
        },
      };
      call(this.inner, wrapped);
    }

    abort(): void {
      this.aborted = true;
      this.inner.abort();
    }

    destroy(): void {
      this.aborted = true;
      this.inner.destroy();
    }
  };
  return GrantLoader as unknown as new (config: Config) => Loader;
}
