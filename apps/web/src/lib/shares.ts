import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  DomainLockSchema,
  EmailSchema,
  normalizeEmail,
  SHARE_MAX_EXPIRY_YEARS,
  type RightsBlock,
  type RightsStatus,
} from '@vision/core';
import { api, ApiError, isClientError, isTimedOutError } from './api';
import { formatUtcDateTime } from './format';

// ------------------------------------------------------------------ types (mirror apps/api/src/routes/shares.ts)

export type ShareStatus = 'active' | 'expired' | 'revoked';
export type ListStatus = ShareStatus | 'all';
export type ShareScope = 'mine' | 'all';
export type EmailDelivery = 'sent' | 'partial' | 'failed' | 'dev-outbox' | 'disabled' | 'none';

export type ExpiryInput =
  { kind: 'days'; days: 7 | 15 | 30 } | { kind: 'date'; at: number } | { kind: 'never' };

export interface ShareListItem {
  id: string;
  title: string;
  createdBy: { id: string; name: string | null };
  createdAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
  flaggedAt: number | null;
  status: ShareStatus;
  itemCount: number;
  viewerCount: number;
  opens: number;
  plays: number;
}

export interface ShareTotals {
  opens: number;
  plays: number;
  watchedMs: number;
  viewers: number;
  forwards: number;
  /** Mean completion 0..1 over every viewer-video stat. Null before anyone has a stat. */
  averageCompletion: number | null;
}

export interface VideoCompletionStat {
  videoId: string;
  average: number | null;
  started: number;
}

export interface ShareViewer {
  id?: string;
  email: string;
  origin: 'invited' | 'forward';
  /** Null when the viewer declined tracking. */
  opens: number | null;
  plays: number | null;
  watchedMs: number | null;
  /** Video id to 0..1. Null when the viewer declined tracking. */
  completionByVideo: Record<string, number> | null;
  firstSeen: number;
  lastSeen: number;
}

export interface ShareItem {
  videoId: string;
  title: string;
  posterUrl: string | null;
  status: 'available' | 'unavailable';
}

export type TimelineType = 'open' | 'play' | 'progress' | 'complete';

export interface ShareDetail {
  share: {
    id: string;
    title: string;
    message: string | null;
    createdBy: { id: string; name: string | null };
    createdAt: number;
    expiresAt: number | null;
    revokedAt: number | null;
    flaggedAt: number | null;
    watermark: boolean;
    namedAckAt: number | null;
    /** `public` watches with the link alone. Absent means the email gate. */
    accessMode?: 'email' | 'public';
    /** Exact viewer domains; null = no organisation lock. */
    domainLock?: string[] | null;
    status: ShareStatus;
  };
  items: ShareItem[];
  viewers: ShareViewer[];
  viewersTruncated: boolean;
  totals: ShareTotals;
  /** One entry per item, in the same order. Covers every viewer, not only `viewers`. */
  videoCompletion: VideoCompletionStat[];
  timeline: { email: string; type: TimelineType; videoId: string; at: number }[];
  problemMetric?: import('@/components/share/RoomMetric').RoomMetricData;
  briefs?: import('@/components/share/ProblemStaff').StaffBrief[];
}

export interface CreateShareInput {
  videoIds: string[];
  recipients: string[];
  message?: string;
  title?: string;
  expiry: ExpiryInput;
  watermark: boolean;
  acknowledgeNamedCustomers?: true;
  /** `email` confirms an address. `public` does not. Omitted stays email-gated. */
  access?: 'email' | 'public';
  domainLock?: string[];
}

export interface CreatedShare {
  id: string;
  url: string;
  emailDelivery: EmailDelivery;
  invitedCount: number;
  failedRecipients: string[];
}

export interface NamedCustomerGroup {
  videoId: string;
  customers: string[];
}

// ------------------------------------------------------------------ queries

export const SHARES_KEY = ['shares'] as const;

interface SharePage {
  items: ShareListItem[];
  nextCursor: string | null;
}

/** `createdBy` narrows the organisation-wide list (`scope` all) to one creator. */
export function useShareList(scope: ShareScope, status: ListStatus, createdBy?: string) {
  const query = useInfiniteQuery({
    queryKey: [...SHARES_KEY, 'list', scope, status, createdBy ?? null],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const search = new URLSearchParams({ scope });
      if (status !== 'all') search.set('status', status);
      if (scope === 'all' && createdBy) search.set('createdBy', createdBy);
      if (pageParam) search.set('cursor', pageParam);
      return api<SharePage>(`/api/shares?${search}`, { signal });
    },
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
  });
  return { ...query, items: query.data?.pages.flatMap((p) => p.items) ?? [] };
}

export const useShare = (id: string) =>
  useQuery({
    queryKey: [...SHARES_KEY, 'detail', id],
    queryFn: ({ signal }) => api<ShareDetail>(`/api/shares/${encodeURIComponent(id)}`, { signal }),
    retry: (count, error) => !isClientError(error) && !isTimedOutError(error) && count < 2,
  });

export function useCreateShare() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateShareInput) =>
      api<CreatedShare>('/api/shares', { method: 'POST', body: input }),
    onSuccess: () => client.invalidateQueries({ queryKey: SHARES_KEY }),
  });
}

export function useSetShareAccess(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (access: 'email' | 'public') =>
      api<{ id: string; accessMode: 'email' | 'public'; domainLock: string[] | null }>(
        `/api/shares/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: { access } },
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: SHARES_KEY }),
  });
}

export function useExtendShare(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (expiry: ExpiryInput) =>
      api<{ id: string; expiresAt: number | null }>(`/api/shares/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { expiry },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: SHARES_KEY }),
  });
}

export function useRevokeShare(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<{ id: string; revokedAt: number }>(`/api/shares/${encodeURIComponent(id)}/revoke`, {
        method: 'POST',
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: SHARES_KEY }),
  });
}

/** The named customers a 409 carries, or null when the error is something else. */
export function namedCustomersOf(error: unknown): NamedCustomerGroup[] | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const groups = (error.details as { namedCustomers?: unknown } | undefined)?.namedCustomers;
  if (!Array.isArray(groups)) return null;
  return groups.filter(
    (g): g is NamedCustomerGroup =>
      !!g && typeof g.videoId === 'string' && Array.isArray(g.customers),
  );
}

/** Ids of videos the API refused because they are not published (409 with `videoIds`), or null. */
export function unavailableVideosOf(error: unknown): string[] | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const ids = (error.details as { videoIds?: unknown } | undefined)?.videoIds;
  return Array.isArray(ids) ? ids.filter((i): i is string => typeof i === 'string') : null;
}

// ------------------------------------------------------------------ rights

export type { RightsBlock, RightsStatus };

export interface RightsVerdictView {
  videoId: string;
  status: RightsStatus;
  block: RightsBlock | null;
  illustrative: boolean;
  caveats: string | null;
  reviewDueAt: number | null;
  expiresAt: number | null;
}

export interface Preflight {
  gate: 'off' | 'enforce';
  verdicts: RightsVerdictView[];
  unavailable: string[];
}

/** Why a story cannot go on a new link, in the words the chooser shows. */
export const RIGHTS_BLOCK_TEXT: Record<RightsBlock, string> = {
  revoked: 'Sharing rights were withdrawn',
  expired: 'Sharing rights have expired',
  stale: 'Its evidence is overdue for review',
  internal_only: 'Approved for internal use only',
  named_client_only: 'Approved for the named client only',
  channel_not_permitted: 'Not approved for sharing by link',
  unreviewed: 'Sharing rights have not been reviewed yet',
};

/** The mailer the invitation form should describe. Members can create screenings, so this is not an admin setting. */
export function useShareDelivery() {
  return useQuery({
    queryKey: [...SHARES_KEY, 'delivery'],
    queryFn: ({ signal }) => api<{ mailer: string }>('/api/shares/delivery', { signal }),
    staleTime: 60_000,
  });
}

/** Rights verdicts for the chosen videos (published ones only), refreshed when the choice changes. */
export function usePreflight(videoIds: readonly string[]) {
  const ids = [...videoIds].sort();
  return useQuery({
    queryKey: [...SHARES_KEY, 'preflight', ids],
    queryFn: ({ signal }) =>
      api<Preflight>(`/api/shares/preflight?videos=${ids.map(encodeURIComponent).join(',')}`, {
        signal,
      }),
    enabled: ids.length > 0,
    staleTime: 30_000,
  });
}

/** The videos a 409 refused under their recorded rights, or null when the error is something else. */
export function rightsBlockedOf(error: unknown): { videoId: string; reason: RightsBlock }[] | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const list = (error.details as { rightsBlocked?: unknown } | undefined)?.rightsBlocked;
  if (!Array.isArray(list)) return null;
  return list.filter(
    (b): b is { videoId: string; reason: RightsBlock } =>
      !!b && typeof b.videoId === 'string' && typeof b.reason === 'string',
  );
}

// ------------------------------------------------------------------ questions

export interface ShareQuestion {
  id: string;
  videoId: string | null;
  videoTitle: string | null;
  askedBy: string;
  body: string;
  status: 'open' | 'answered' | 'resolved';
  answer: string | null;
  answeredAt: number | null;
  resolvedAt: number | null;
  createdAt: number;
}

export interface ShareQuestions {
  items: ShareQuestion[];
  truncated: boolean;
  brief: { open: number; awaitingConfirmation: number; resolved: number; text: string };
}

export const useShareQuestions = (id: string) =>
  useQuery({
    queryKey: [...SHARES_KEY, 'questions', id],
    queryFn: ({ signal }) =>
      api<ShareQuestions>(`/api/shares/${encodeURIComponent(id)}/questions`, { signal }),
  });

export function useAnswerQuestion(shareId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { questionId: string; answer: string; status: ShareQuestion['status'] }) =>
      api(
        `/api/shares/${encodeURIComponent(shareId)}/questions/${encodeURIComponent(input.questionId)}/answer`,
        { method: 'POST', body: { answer: input.answer, status: input.status } },
      ),
    onSettled: () => client.invalidateQueries({ queryKey: [...SHARES_KEY, 'questions', shareId] }),
  });
}

// ------------------------------------------------------------------ the link

/** The screening's link, fetched when asked for (creator or admin). Never cached by the client. */
export const fetchShareLink = (id: string) =>
  api<{ url: string }>(`/api/shares/${encodeURIComponent(id)}/link`).then((r) => r.url);

// ------------------------------------------------------------------ recipients

export const MAX_RECIPIENTS = 50;
export const MAX_LOCK_DOMAINS = 20;

/** Exact domains typed for a lock (comma, space or line separated). Wildcards and addresses are reported, not guessed. */
export function parseLockDomains(text: string): { domains: string[]; invalid: string[] } {
  const parts = text
    .split(/[\s,;]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const domains: string[] = [];
  const invalid: string[] = [];
  for (const part of parts) {
    if (!DomainLockSchema.safeParse([part]).success) invalid.push(part);
    else if (!domains.includes(part)) domains.push(part);
  }
  return { domains, invalid };
}

export interface ParsedRecipients {
  valid: string[];
  invalid: string[];
}

/** `Jane Doe <jane@x.com>` (an address mail clients paste): the display name is dropped, the address kept. */
// Starts at the beginning or after a separator (not inside the domain of the address before it). No lookbehind:
// older Safari cannot parse one. The separator is captured and put back.
const NAMED_ADDRESS = /(^|[\s;,>])(?:"[^"]*"|[^<>;,@"]*)\s*<([^<>\s]+)>/g;

/**
 * Splits pasted text on commas, semicolons and whitespace, normalises and validates each address. Entries written
 * as `Name <address>` (Outlook, Gmail) give the address; the name is dropped.
 */
export function parseRecipients(text: string): ParsedRecipients {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.replace(NAMED_ADDRESS, '$1 $2 ').split(/[\s,;<>]+/)) {
    const token = raw.trim().replace(/^["']|["']$/g, '');
    if (!token) continue;
    const parsed = EmailSchema.safeParse(token);
    if (parsed.success) valid.push(normalizeEmail(token));
    else invalid.push(token);
  }
  return { valid, invalid };
}

// ------------------------------------------------------------------ expiry

/** `YYYY-MM-DD` of a UTC calendar date. Custom expiry does not follow the browser's zone. */
export function toDateInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** Earliest and latest custom expiry day: tomorrow, and the day before five years from today, in UTC. */
export function customDateBounds(now: number = Date.now()): { min: string; max: string } {
  const min = new Date(now);
  min.setUTCDate(min.getUTCDate() + 1);
  const max = new Date(now);
  max.setUTCFullYear(max.getUTCFullYear() + SHARE_MAX_EXPIRY_YEARS);
  max.setUTCDate(max.getUTCDate() - 1);
  return { min: toDateInput(min), max: toDateInput(max) };
}

/** True when `year-month-day` is that UTC calendar day. `2026-02-31` is not. */
function isUtcCalendarDay(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
}

/**
 * The last moment (23:59:59 UTC) of a real `YYYY-MM-DD` day, as epoch milliseconds.
 * A day that is not on the calendar is null. It is not rolled into the next month.
 */
export function endOfDay(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isUtcCalendarDay(year, month, day)) return null;
  return Date.UTC(year, month - 1, day, 23, 59, 59, 0);
}

/** The resolved custom expiry in UTC, or null when `value` is not a real calendar day. */
export function resolvedExpiryText(value: string): string | null {
  const at = endOfDay(value);
  return at === null ? null : formatUtcDateTime(at);
}

/** True when `value` is a date between `min` and `max` (inclusive, `YYYY-MM-DD` compares as text). */
export const isDateWithin = (value: string, min: string, max: string): boolean =>
  endOfDay(value) !== null && value >= min && value <= max;

// ------------------------------------------------------------------ analytics maths

export interface VideoCompletion {
  videoId: string;
  /** Mean completion (0..1) of the viewers who started the video; null when nobody did. */
  average: number | null;
  /** Viewers who started it. */
  started: number;
}

export function completionPerVideo(
  items: readonly { videoId: string }[],
  viewers: readonly ShareViewer[],
): VideoCompletion[] {
  return items.map(({ videoId }) => {
    const values = viewers.flatMap((v) => {
      const c = v.completionByVideo?.[videoId];
      return c === undefined ? [] : [c];
    });
    const sum = values.reduce((a, b) => a + b, 0);
    return {
      videoId,
      average: values.length > 0 ? sum / values.length : null,
      started: values.length,
    };
  });
}

/** Mean completion over every (viewer, video) pair that was started; null when nothing was. */
export function averageCompletion(viewers: readonly ShareViewer[]): number | null {
  const values = viewers.flatMap((v) => Object.values(v.completionByVideo ?? {}));
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** How a screening can be extended: only to a later moment than its current expiry. */
export interface ExtendOptions {
  days7: boolean;
  days30: boolean;
  never: boolean;
  /** Earliest day (`YYYY-MM-DD`) a picked date may be: tomorrow, and after the current expiry day. */
  minDate: string;
  maxDate: string;
  /** False when there is nothing longer to offer (it never expires). */
  any: boolean;
}

export function extendOptions(expiresAt: number | null, now: number = Date.now()): ExtendOptions {
  const { min, max } = customDateBounds(now);
  const after = expiresAt === null ? Infinity : expiresAt;
  const dayAfterExpiry = expiresAt === null ? null : toDateInput(new Date(expiresAt + 86_400_000));
  const minDate = dayAfterExpiry && dayAfterExpiry > min ? dayAfterExpiry : min;
  const o = {
    days7: now + 7 * 86_400_000 > after,
    days30: now + 30 * 86_400_000 > after,
    never: expiresAt !== null,
    minDate,
    maxDate: max,
    any: false,
  };
  o.any = o.days7 || o.days30 || o.never || minDate <= max;
  return expiresAt === null ? { ...o, any: false } : o;
}

/** Erasing a viewer replaces the address with a marker that has no `@` (`erased`, `erased:<id>`). */
export const isErasedViewer = (email: string): boolean => !email.includes('@');

export const domainOf = (email: string): string => email.slice(email.lastIndexOf('@') + 1);
