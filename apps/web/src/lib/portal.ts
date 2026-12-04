import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { RightsBlock, RightsStatus } from '@vision/core';
import { useEffect } from 'react';
import { toast } from '@/components/ui/toast';
import { api } from './api';
import { useAdminMutation } from './admin';

/** Admin-portal data: taxonomy, customers, settings, users, audit, analytics, privacy, notifications. */

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.';

// ------------------------------------------------------------------ taxonomy

export type TermKind = 'service_line' | 'offer' | 'use_case';

export interface Term {
  id: string;
  kind: TermKind;
  name: string;
  slug: string;
  position: number;
  active: boolean;
}

export const useTerms = (kind: TermKind) =>
  useQuery({
    queryKey: ['admin', 'taxonomy', kind],
    queryFn: ({ signal }) =>
      api<{ items: Term[] }>(`/api/admin/taxonomy/${kind}`, { signal }).then((r) => r.items),
  });

/** Every change to a term also refreshes the library, whose filters list the active terms. */
export function useTermActions(kind: TermKind) {
  const base = `/api/admin/taxonomy/${kind}`;
  return {
    create: useAdminMutation(
      (input: { name: string; position?: number }) =>
        api<{ term: Term }>(base, { method: 'POST', body: input }),
      { library: true },
    ),
    update: useAdminMutation(
      (input: { id: string; name?: string; active?: boolean; position?: number }) => {
        const { id, ...body } = input;
        return api<{ term: Term }>(`${base}/${id}`, { method: 'PATCH', body });
      },
      { library: true },
    ),
    remove: useAdminMutation(
      (id: string) =>
        api<{ id: string; deactivated: boolean }>(`${base}/${id}`, { method: 'DELETE' }),
      { library: true },
    ),
  };
}

// ------------------------------------------------------------------ customers and the not-a-customer list

export function useCustomerActions() {
  return {
    create: useAdminMutation(
      (input: { name: string; aliases: string[] }) =>
        api('/api/admin/customers', { method: 'POST', body: input }),
      { library: true },
    ),
    update: useAdminMutation(
      (input: { id: string; name?: string; aliases?: string[] }) => {
        const { id, ...body } = input;
        return api(`/api/admin/customers/${id}`, { method: 'PATCH', body });
      },
      { library: true },
    ),
    remove: useAdminMutation(
      (id: string) => api<void>(`/api/admin/customers/${id}`, { method: 'DELETE' }),
      { library: true },
    ),
  };
}

export interface IgnoredOrg {
  id: string;
  name: string;
  reason: string | null;
  createdAt: number;
}

export const useIgnoredOrgs = () =>
  useQuery({
    queryKey: ['admin', 'ignored-orgs'],
    queryFn: ({ signal }) =>
      api<{ items: IgnoredOrg[] }>('/api/admin/ignored-orgs', { signal }).then((r) => r.items),
  });

export function useIgnoredActions() {
  return {
    create: useAdminMutation((input: { name: string; reason?: string }) =>
      api('/api/admin/ignored-orgs', { method: 'POST', body: input }),
    ),
    remove: useAdminMutation((id: string) =>
      api<void>(`/api/admin/ignored-orgs/${id}`, { method: 'DELETE' }),
    ),
  };
}

// ------------------------------------------------------------------ sign-in domains

export const useDomains = () =>
  useQuery({
    queryKey: ['admin', 'domains'],
    queryFn: ({ signal }) =>
      api<{ items: { domain: string; createdAt: number }[] }>('/api/admin/allowed-domains', {
        signal,
      }).then((r) => r.items),
  });

export function useDomainActions() {
  return {
    create: useAdminMutation((domain: string) =>
      api('/api/admin/allowed-domains', { method: 'POST', body: { domain } }),
    ),
    remove: useAdminMutation((domain: string) =>
      api<void>(`/api/admin/allowed-domains/${encodeURIComponent(domain)}`, { method: 'DELETE' }),
    ),
  };
}

// ------------------------------------------------------------------ settings

export interface PlatformSettings {
  retentionMonths: number;
  rightsGate?: 'off' | 'enforce';
  aiProvider: string;
}

export const useSettings = () =>
  useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: ({ signal }) => api<PlatformSettings>('/api/admin/settings', { signal }),
  });

export const useSaveRetention = () =>
  useAdminMutation(async (retentionMonths: number) => {
    const saved = await api<PlatformSettings>('/api/admin/settings', {
      method: 'PUT',
      body: { retentionMonths },
    });
    // Fired from the request, not from the form's onSuccess: saving remounts the form
    // when the settings query updates, and that remount can drop the later callback.
    const unit = retentionMonths === 1 ? 'month' : 'months';
    toast.success({ title: `Retention set to ${retentionMonths} ${unit}` });
    return saved;
  });

export interface RoomPolicy {
  rightsGate: 'off' | 'enforce';
}

export const useSaveRoomPolicy = () =>
  useAdminMutation((policy: RoomPolicy) =>
    api<PlatformSettings>('/api/admin/settings/rooms', { method: 'PUT', body: policy }),
  );

// ------------------------------------------------------------------ story rights

export interface VideoRights {
  status: RightsStatus;
  audience: 'internal' | 'named_client' | 'external' | null;
  channels: ('link' | 'email' | 'meeting')[];
  evidenceSource: string | null;
  evidenceDate: number | null;
  caveats: string | null;
  approvedVersionId: string | null;
  reviewDueAt: number | null;
  expiresAt: number | null;
  ownerRole: string | null;
}

export interface VideoRightsView {
  rights: (VideoRights & { updatedAt: number; updatedBy: string | null }) | null;
  gate: 'off' | 'enforce';
  verdict: { status: RightsStatus; block: RightsBlock | null; illustrative: boolean };
}

export const useVideoRights = (videoId: string) =>
  useQuery({
    queryKey: ['admin', 'videos', videoId, 'rights'],
    queryFn: ({ signal }) =>
      api<VideoRightsView>(`/api/admin/videos/${encodeURIComponent(videoId)}/rights`, { signal }),
  });

export type VideoRightsWrite = Omit<VideoRights, 'evidenceDate' | 'reviewDueAt' | 'expiresAt'> & {
  evidenceDate: string | null;
  reviewDueAt: string | null;
  expiresAt: string | null;
};

export const useSaveVideoRights = (videoId: string) =>
  useAdminMutation((rights: VideoRightsWrite) =>
    api<VideoRightsView>(`/api/admin/videos/${encodeURIComponent(videoId)}/rights`, {
      method: 'PUT',
      body: rights,
    }),
  );

// ------------------------------------------------------------------ users

export interface StaffRow {
  id: string;
  email: string;
  name: string;
  jobTitle?: string | null;
  role: 'admin' | 'member';
  roles?: { id: string; name: string }[];
  createdAt: number;
  lastLoginAt: number | null;
  disabledAt: number | null;
}

interface UserPage {
  items: StaffRow[];
  nextCursor: string | null;
}

/** All staff accounts: pages of 100 are fetched until the list is complete (a company-sized list). */
export function useStaff() {
  const query = useInfiniteQuery({
    queryKey: ['admin', 'users'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: '100' });
      if (pageParam) params.set('cursor', pageParam);
      return api<UserPage>(`/api/admin/users?${params}`, { signal });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = query;
  // Fetch the remaining pages one after the other. Never while a page is loading, and never after a failure:
  // a failed page leaves `hasNextPage` true, which would otherwise start another request on every render.
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
    // The page count is a dependency so a page that arrives without a visible "fetching" render still continues.
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage, query.data?.pages.length]);
  return {
    ...query,
    items: query.data?.pages.flatMap((p) => p.items) ?? [],
    loading: query.isPending || hasNextPage,
  };
}

export const usePatchUser = () =>
  useAdminMutation((input: { id: string; role?: 'admin' | 'member'; disabled?: boolean }) => {
    const { id, ...body } = input;
    return api(`/api/admin/users/${id}`, { method: 'PATCH', body });
  });

// ------------------------------------------------------------------ audit

export interface AuditRow {
  id: string;
  actorType: string;
  actorId: string | null;
  actorName: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: number;
}

export interface AuditFilter {
  prefix: string;
  actorId: string;
  /** `YYYY-MM-DD`, local time, inclusive. */
  from: string;
  to: string;
}

/** Local midnight at the start of a real `YYYY-MM-DD` day, or null when that day does not exist. */
export function localDayStart(day: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const at = new Date(year, month - 1, date);
  if (at.getFullYear() !== year || at.getMonth() !== month - 1 || at.getDate() !== date)
    return null;
  return at.getTime();
}

export function useAudit(filter: AuditFilter) {
  const query = useInfiniteQuery({
    queryKey: ['admin', 'audit', filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: '50' });
      if (filter.prefix) params.set('prefix', filter.prefix);
      if (filter.actorId) params.set('actorId', filter.actorId);
      const from = filter.from ? localDayStart(filter.from) : null;
      const to = filter.to ? localDayStart(filter.to) : null;
      if (from !== null) params.set('from', String(from));
      // The end day is inclusive: up to the last millisecond of it.
      if (to !== null) params.set('to', String(to + 86_400_000 - 1));
      if (pageParam) params.set('cursor', pageParam);
      return api<{ items: AuditRow[]; nextCursor: string | null }>(`/api/admin/audit?${params}`, {
        signal,
      });
    },
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
  });
  return { ...query, items: query.data?.pages.flatMap((p) => p.items) ?? [] };
}

// ------------------------------------------------------------------ analytics

export type Period = 30 | 90 | 365;

export interface GlobalAnalytics {
  days: Period;
  /** Epoch ms. Events and first verifications from this moment on are in the window. */
  since: number;
  /** Epoch ms of the request. Published videos and active screenings are a snapshot at this instant. */
  now: number;
  totals: {
    publishedVideos: number;
    screeningsCreated: number;
    activeScreenings: number;
    viewers: number;
    opens: number;
    plays: number;
    watchedMs: number;
    forwards: number;
  };
  topByPlays: { videoId: string; title: string; plays: number; watchedMs: number }[];
  topByShares: { videoId: string; title: string; shares: number }[];
  topSharers: { userId: string; name: string; screenings: number }[];
  recentForwards: {
    viewerId: string;
    domain: string;
    shareId: string;
    shareTitle: string | null;
    at: number;
  }[];
}

export const useGlobalAnalytics = (days: Period) =>
  useQuery({
    queryKey: ['admin', 'analytics', days],
    queryFn: ({ signal }) => api<GlobalAnalytics>(`/api/admin/analytics?days=${days}`, { signal }),
    placeholderData: keepPreviousData,
  });

// ------------------------------------------------------------------ privacy

export interface EraseResult {
  erased: true;
  viewers: number;
}

export const useEraseData = () =>
  useMutation({
    // `confirm` is what was typed in the dialog: the server checks it against the address.
    mutationFn: ({ email, confirm }: { email: string; confirm: string }) =>
      api<EraseResult>('/api/admin/privacy/erase', { method: 'POST', body: { email, confirm } }),
  });

/** Downloads the export as a file. Throws the API's message when the request fails. */
export async function downloadExport(email: string): Promise<void> {
  // POST, so the address is in the body and never in a URL.
  const data = await api<unknown>('/api/admin/privacy/export', { method: 'POST', body: { email } });
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'vision-export.json';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ------------------------------------------------------------------ notifications

export interface NotificationItem {
  id: string;
  kind: string;
  payload: Record<string, string> | null;
  createdAt: number;
  readAt: number | null;
}

export const NOTIFICATIONS_KEY = ['notifications'] as const;

export function useNotificationList(enabled: boolean) {
  const query = useInfiniteQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'list'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: '30' });
      if (pageParam) params.set('cursor', pageParam);
      return api<{ items: NotificationItem[]; nextCursor: string | null }>(
        `/api/notifications?${params}`,
        { signal },
      );
    },
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
  return { ...query, items: query.data?.pages.flatMap((p) => p.items) ?? [] };
}

export function useMarkRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/notifications/${id}/read`, { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
}
