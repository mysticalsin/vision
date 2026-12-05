import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import type { Chapter } from '@/components/player/Chapters';
import type { PlayerEvent } from '@/components/player/events';
import { api, ApiError } from './api';

/**
 * The screening link's landing state. `verify` is the only answer before a session, for a live link and a dead one.
 * `ended` is kept for a playback of a session that has already been told the screening is over.
 * `active` is the older shape, still rendered if a test supplies it.
 */
export type Landing =
  | { state: 'verify' }
  | { state: 'ended' }
  | {
      state: 'active';
      sender: { name: string };
      title: string;
      itemCount: number;
      /** `null`: the link never expires. */
      expiresAt: number | null;
      /** Only some organisations (and the people invited by name) may open it. */
      access?: { limited: boolean };
    };

export interface ReelItem {
  videoId: string;
  title: string;
  durationMs: number | null;
  posterUrl: string | null;
  chapters: Chapter[];
  /** The owner recorded it as an illustration, not client evidence: the room labels it so. */
  illustrative?: boolean;
  available: boolean;
}

/** The viewer's choice about optional watch analytics. `analytics: null` means no choice yet (not a refusal). */
export interface ViewerConsent {
  required: boolean;
  analytics: boolean | null;
  policyVersion: string;
}

/** What a verified viewer gets: the playlist and who is watching. */
export interface Reel {
  title: string;
  /** The sender's note. Absent until the viewer is verified; null when they wrote none. */
  message: string | null;
  expiresAt: number | null;
  sender: { name: string; email: string };
  /** Null on a fully public link: there is no address. */
  viewerEmail: string | null;
  /** `public` watches with the link alone. Absent on older responses, which stay email-gated. */
  access?: 'email' | 'public';
  watermark: boolean;
  consent?: ViewerConsent;
  items: ReelItem[];
}

/** Optional analytics may be reported: always when consent is not required, else only after an accept. */
export const analyticsOn = (consent: ViewerConsent | undefined): boolean =>
  !consent?.required || consent.analytics === true;

/** Every viewer endpoint of one screening. The token is base64url, so it needs no escaping, but is escaped anyway. */
export const viewerBase = (token: string) => `/api/public/s/${encodeURIComponent(token)}`;

export function useLanding(token: string) {
  return useQuery({
    queryKey: ['viewer', token, 'landing'],
    queryFn: () => api<Landing>(viewerBase(token)),
    retry: false,
    staleTime: Infinity,
  });
}

/**
 * The playlist. 401: no session for this screening yet. 410: the screening has ended.
 * A story can be revoked while the tab is in the background. The browser fires `visibilitychange`
 * on the document, and that event does not reach the window, so coming back loads the reel again.
 */
export function useScreeningReel(token: string) {
  const query = useQuery({
    queryKey: ['viewer', token, 'reel'],
    queryFn: () => api<Reel>(`${viewerBase(token)}/reel`),
    retry: false,
    staleTime: 30_000,
  });
  const { refetch } = query;
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refetch();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [refetch]);
  return query;
}

// ------------------------------------------------------------------ consent and questions

/** Records the choice and updates the playlist's copy of it, so the banner goes and reporting follows at once. */
export function useConsentChoice(token: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { analytics: boolean; policyVersion: string }) =>
      api<{ analytics: boolean; policyVersion: string }>(`${viewerBase(token)}/consent`, {
        method: 'POST',
        body: input,
      }),
    onSuccess: (saved) => {
      qc.setQueryData<Reel>(['viewer', token, 'reel'], (reel) =>
        reel?.consent
          ? { ...reel, consent: { ...reel.consent, analytics: saved.analytics } }
          : reel,
      );
    },
  });
}

export type QuestionStatus = 'open' | 'answered' | 'resolved';

export interface ViewerQuestion {
  id: string;
  videoId: string | null;
  videoTitle: string | null;
  body: string;
  status: QuestionStatus;
  answer: string | null;
  answeredAt: number | null;
  resolvedAt: number | null;
  createdAt: number;
}

/** The viewer's own questions on this link (nobody else watching it sees them). */
export function useViewerQuestions(token: string) {
  return useQuery({
    queryKey: ['viewer', token, 'questions'],
    queryFn: () => api<{ items: ViewerQuestion[] }>(`${viewerBase(token)}/questions`),
    retry: false,
  });
}

export function useAskQuestion(token: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { body: string; videoId?: string }) =>
      api<{ id: string }>(`${viewerBase(token)}/questions`, { method: 'POST', body: input }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['viewer', token, 'questions'] }),
  });
}

export function useResolveQuestion(token: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (questionId: string) =>
      api(`${viewerBase(token)}/questions/${encodeURIComponent(questionId)}/resolve`, {
        method: 'POST',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['viewer', token, 'questions'] }),
  });
}

/** How sign-in codes are delivered: by Vision itself (`otp`) or by Cloudflare Access One-time PIN. */
export type AuthProvider = 'otp' | 'cloudflare-access';

/**
 * The sign-in method, `undefined` while it is being asked, and `unavailable` when it could not be had. There is no
 * safe default to guess: the email form against a Cloudflare Access deployment would send nothing, so the pages
 * say sign-in is unavailable and offer a retry (`retry`) rather than show a form that cannot work.
 */
export function useAuthProvider(): {
  provider: AuthProvider | 'unavailable' | undefined;
  retry: () => void;
  /** A retry is in flight. */
  retrying: boolean;
} {
  const meta = useViewerMeta();
  const retry = () => void meta.refetch();
  const retrying = meta.isFetching;
  // A retry after a failure goes back to `pending`: keep showing the unavailable card (with its progress) meanwhile.
  if (meta.isPending && meta.errorUpdateCount > 0)
    return { provider: 'unavailable', retry, retrying };
  if (meta.isPending) return { provider: undefined, retry, retrying };
  if (meta.isError) return { provider: 'unavailable', retry, retrying };
  return { provider: meta.data?.authProvider ?? 'otp', retry, retrying };
}

/** Facts every screening page shows, whatever the link. */
export function useViewerMeta() {
  return useQuery({
    queryKey: ['viewer', 'meta'],
    queryFn: () =>
      api<{ privacyContactEmail: string; authProvider?: AuthProvider; retentionMonths?: number }>(
        '/api/public/meta',
      ),
    retry: false,
    staleTime: Infinity,
  });
}

export const isStatus = (err: unknown, status: number): boolean =>
  err instanceof ApiError && err.status === status;

/** Seconds until a rate-limited request may be repeated (from the error details), when the server said. */
export function retryAfterSeconds(err: unknown): number | undefined {
  if (!(err instanceof ApiError) || err.code !== 'rate_limited') return undefined;
  const ms = (err.details as { retryAfterMs?: unknown } | undefined)?.retryAfterMs;
  return typeof ms === 'number' && Number.isFinite(ms)
    ? Math.max(1, Math.ceil(ms / 1000))
    : undefined;
}

/** `45 seconds`, `1 minute`, `12 minutes`, `2 hours`: rounded up, because it is a wait, not a countdown. */
export function formatWait(seconds: number): string {
  if (seconds < 60) {
    const n = Math.max(1, Math.ceil(seconds));
    return n === 1 ? '1 second' : `${n} seconds`;
  }
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

export const firstAvailable = (items: readonly ReelItem[]): ReelItem | undefined =>
  items.find((i) => i.available);

/** The next video after `videoId` that can be played; none when it was the last one. */
export function nextAvailable(items: readonly ReelItem[], videoId: string): ReelItem | undefined {
  const at = items.findIndex((i) => i.videoId === videoId);
  return items.slice(at + 1).find((i) => i.available);
}

/**
 * Which story stays on screen after the reel is loaded again. The one already playing, when it can
 * still be played. Otherwise the next story after it in the reel as it was, if that story can still
 * be played, or the first one remaining. Null only when nothing can be played.
 */
export function resumeId(
  prior: readonly ReelItem[],
  items: readonly ReelItem[],
  currentId: string | null,
): string | null {
  if (currentId && items.some((item) => item.videoId === currentId && item.available)) {
    return currentId;
  }
  if (currentId) {
    const at = prior.findIndex((item) => item.videoId === currentId);
    if (at >= 0) {
      const next = prior
        .slice(at + 1)
        .find((item) => items.some((now) => now.videoId === item.videoId && now.available));
      if (next) return next.videoId;
    }
  }
  return firstAvailable(items)?.videoId ?? null;
}

/**
 * Reports one analytics event. Fire and forget, with `keepalive` so a report made while the page is going away
 * (tab closed, navigated) still leaves. Resolves to the HTTP status, 0 when the network failed: never rejects.
 */
export function sendViewerEvent(
  token: string,
  videoId: string,
  event: PlayerEvent | { type: 'open'; positionMs: 0; watchedDeltaMs: 0 },
): Promise<number> {
  return fetch(`${viewerBase(token)}/events`, {
    method: 'POST',
    keepalive: true,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Vision-Request': '1' },
    body: JSON.stringify({ videoId, ...event }),
  }).then(
    (res) => res.status,
    () => 0,
  );
}

/** The tab title, and a request to search engines to stay away: a screening link is private. */
export function useViewerDocument(): void {
  useEffect(() => {
    document.title = 'Vision · Mantu';
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.append(meta);
    return () => meta.remove();
  }, []);
}

// ------------------------------------------------------------------ what this browser session has watched

export interface Watched {
  /** The furthest point reached, 0 to 1. */
  ratio: number;
  /** The video ran to its end. */
  done: boolean;
}

const WATCHED_KEY = 'vision.watched';

function readWatched(): Record<string, Watched> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(WATCHED_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, Watched>)
      : {};
  } catch {
    return {};
  }
}

/**
 * How far this browser tab got in each video, for the playlist ticks. Kept in the tab's session storage only: it
 * is a convenience, the sender's numbers come from the server. Works in memory when storage is blocked.
 * `forget` drops the ticks when the viewer refuses, which is also when the stored copy is removed.
 */
export function useWatched() {
  const [watched, setWatched] = useState<Record<string, Watched>>(readWatched);
  const forget = useCallback(() => {
    setWatched((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, []);
  const record = useCallback(
    (videoId: string, positionMs: number, durationMs: number | null, done: boolean) => {
      setWatched((prev) => {
        const before = prev[videoId];
        const ratio = durationMs && durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;
        const next: Watched = {
          ratio: done ? 1 : Math.max(before?.ratio ?? 0, ratio),
          done: done || before?.done === true,
        };
        if (before && before.ratio === next.ratio && before.done === next.done) return prev;
        const all = { ...prev, [videoId]: next };
        try {
          sessionStorage.setItem(WATCHED_KEY, JSON.stringify(all));
        } catch {
          /* kept in memory only */
        }
        return all;
      });
    },
    [],
  );
  return { watched, record, forget };
}
