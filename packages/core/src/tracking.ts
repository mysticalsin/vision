import './zod-jitless.js';
import { z } from 'zod';
import { AppError } from './errors.js';
import type { RateLimiter } from './ports.js';
import { ViewerEventBody, type ViewerEventType } from './schemas/events.js';

/** The most watch time one event may claim: the player reports every few seconds. */
export const MAX_WATCHED_DELTA_MS = 15_000;
/** Events accepted per viewer session per minute. */
export const VIEWER_EVENTS_PER_MINUTE = 120;
const MINUTE_MS = 60_000;

/**
 * What the server accepts for a tracking event. Same as the wire contract (`ViewerEventBody`) except that an
 * oversized `watchedDeltaMs` is clamped rather than refused (a stalled tab or a skewed clock must not lose the
 * event), so the one limit lives in `normalizeEvent`.
 */
export const ViewerEventInput = ViewerEventBody.extend({
  watchedDeltaMs: z.number().int().min(0),
});

/** `complete` latches completion only from this fraction of the duration on. */
export const COMPLETE_FRACTION = 0.9;

/*
 * Tracking is CLIENT-REPORTED: the player sends these events, so a viewer who tampers with their own browser can
 * inflate or falsify their own numbers. The server bounds each event (delta, position, rate, 90% for completion)
 * but cannot prove playback. Analytics are indicative, not evidence.
 */

export interface NormalizedEvent {
  type: ViewerEventType;
  /** Playback position, within [0, duration] when the duration is known. */
  positionMs: number;
  /** Watch time this event adds: only `progress` and `complete` carry any, at most `MAX_WATCHED_DELTA_MS`. */
  watchedMs: number;
}

export function normalizeEvent(
  event: { type: ViewerEventType; positionMs: number; watchedDeltaMs: number },
  durationMs: number | null,
): NormalizedEvent {
  const positionMs =
    durationMs === null ? event.positionMs : Math.min(Math.max(event.positionMs, 0), durationMs);
  // A `complete` that is not near the end is not completion (a stray or scripted event): it counts as progress.
  const type =
    event.type === 'complete' && durationMs !== null && positionMs < durationMs * COMPLETE_FRACTION
      ? 'progress'
      : event.type;
  const counts = type === 'progress' || type === 'complete';
  return {
    type,
    positionMs,
    watchedMs: counts ? Math.min(Math.max(event.watchedDeltaMs, 0), MAX_WATCHED_DELTA_MS) : 0,
  };
}

/** The aggregate change an event makes to its (share, viewer, video) row. Only the counters it touches are set. */
export function statDeltaOf(e: NormalizedEvent): {
  opens?: number;
  plays?: number;
  watchedMs?: number;
  positionMs?: number;
  completed?: boolean;
} {
  switch (e.type) {
    case 'open':
      return { opens: 1 };
    case 'play':
      return { plays: 1, positionMs: e.positionMs };
    case 'progress':
      return { watchedMs: e.watchedMs, positionMs: e.positionMs };
    case 'complete':
      return { watchedMs: e.watchedMs, positionMs: e.positionMs, completed: true };
  }
}

/** Counts one tracking event against its session's per-minute limit; throws `rate_limited` (429) beyond it. */
export async function enforceViewerEventLimit(
  limiter: RateLimiter,
  sessionKey: string,
): Promise<void> {
  const r = await limiter.hit(`viewer:events:${sessionKey}`, VIEWER_EVENTS_PER_MINUTE, MINUTE_MS);
  if (!r.allowed) {
    throw new AppError('rate_limited', 'Too many requests', { retryAfterMs: r.retryAfterMs });
  }
}
