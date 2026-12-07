import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { api } from './api';
import type { GrantSource } from '@/components/player/VisionPlayer';

export const POLL_MS = 2_000;

export type VersionStatus = 'uploading' | 'processing' | 'needs_review' | 'ready' | 'failed';
export type VideoStatus = 'processing' | 'needs_review' | 'published' | 'archived' | 'deleted';
export type Section = 'customers' | 'anonymised';
export type DetectionStatus = 'pending' | 'confirmed' | 'dismissed';

export interface AdminVideoRow {
  id: string;
  title: string;
  description: string | null;
  status: VideoStatus;
  section: Section | null;
  currentVersionId: string | null;
  publishedVersionId: string | null;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
  currentVersion: { number: number; status: VersionStatus; error: string | null } | null;
  pendingDetections: number;
}

/** What the admin sees for a video: its latest version's state first, then the video's own. */
export type VideoStateKey =
  'processing' | 'needs_review' | 'new_version_review' | 'failed' | 'published' | 'archived';

export function videoStateOf(
  video: Pick<AdminVideoRow, 'status' | 'publishedVersionId' | 'currentVersion'>,
): VideoStateKey {
  const version = video.currentVersion?.status;
  if (version === 'failed') return 'failed';
  if (version === 'processing' || version === 'uploading') return 'processing';
  if (version === 'needs_review') {
    return video.publishedVersionId ? 'new_version_review' : 'needs_review';
  }
  if (video.status === 'archived') return 'archived';
  if (video.status === 'published') return 'published';
  return video.status === 'needs_review' ? 'needs_review' : 'processing';
}

export interface AdminVersion {
  id: string;
  number: number;
  status: VersionStatus;
  error: string | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  sourceName: string | null;
  sourceSize: number | null;
  createdAt: number;
  createdBy: string | null;
}

export interface SourceFileRow {
  id: string;
  name: string;
  size: number;
  createdAt: number;
}

export interface AdminVideoDetail {
  video: AdminVideoRow & {
    serviceLineId: string | null;
    offerId: string | null;
    language: string | null;
    ownerUserId: string | null;
  };
  versions: AdminVersion[];
  customerIds: string[];
  useCaseIds: string[];
  sources: SourceFileRow[];
  /** Lifetime counts: views, plays, and the number of screenings that include the video. */
  engagement: { views: number; plays: number; shares: number };
}

export interface Detection {
  id: string;
  text: string;
  normalized: string;
  source: 'speech' | 'screen';
  startMs: number | null;
  confidence: number | null;
  status: DetectionStatus;
  matchedCustomerId: string | null;
  matchedCustomerName: string | null;
  resolutionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: number | null;
  frameUrl: string | null;
}

export interface Suggestions {
  title?: string;
  description?: string;
  serviceLine?: string;
  offer?: string;
  useCases?: string[];
  language?: string;
  serviceLineId: string | null;
  offerId: string | null;
  useCaseIds: string[];
}

export interface Analysis {
  summary: string | null;
  chapters: { startMs: number; title: string }[] | null;
  transcript: { startMs: number; endMs: number; text: string }[] | null;
  languageDetected: string | null;
}

export interface ReviewData {
  video: AdminVideoDetail['video'];
  version: AdminVersion & { hlsPrefix: string | null; posterKey: string | null };
  analysis: Analysis | null;
  detections: Detection[];
  suggestions: Suggestions;
}

export interface QueueItem {
  videoId: string;
  versionId: string;
  versionNumber: number;
  title: string;
  posterUrl: string | null;
  uploadedAt: number;
  uploadedBy: string | null;
  isNewVersion: boolean;
  detections: { pending: number; total: number };
}

export interface Summary {
  counts: {
    needsReview: number;
    processing: number;
    failed: number;
    published: number;
    screeningsActive: number;
  };
  recentActivity: {
    id: string;
    action: string;
    targetType: string | null;
    targetId: string | null;
    at: number;
    actorName: string | null;
  }[];
}

export interface AdminCustomer {
  id: string;
  name: string;
  aliases: string[];
  videoCount: number;
}

export type VideoFilter =
  'all' | 'needs_review' | 'processing' | 'failed' | 'published' | 'archived';

const FILTER_QUERY: Record<VideoFilter, string> = {
  all: '',
  needs_review: 'versionStatus=needs_review',
  processing: 'versionStatus=processing',
  failed: 'versionStatus=failed',
  published: 'status=published',
  archived: 'status=archived',
};

const anyProcessing = (rows: readonly AdminVideoRow[]) =>
  rows.some((v) => videoStateOf(v) === 'processing');

/** The admin video list for a filter, newest first. Refreshes every 5 s while any video is processing. */
export function useAdminVideos(filter: VideoFilter, search = '') {
  const query = useInfiniteQuery({
    queryKey: ['admin', 'videos', filter, search],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams(FILTER_QUERY[filter]);
      params.set('limit', '30');
      if (search) params.set('q', search);
      if (pageParam) params.set('cursor', pageParam);
      return api<{ items: AdminVideoRow[]; nextCursor: string | null }>(
        `/api/admin/videos?${params}`,
        { signal },
      );
    },
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    refetchInterval: (q) =>
      anyProcessing(q.state.data?.pages.flatMap((p) => p.items) ?? []) ? POLL_MS : false,
  });
  return { ...query, items: query.data?.pages.flatMap((p) => p.items) ?? [] };
}

export const useAdminVideo = (id: string) =>
  useQuery({
    queryKey: ['admin', 'video', id],
    queryFn: ({ signal }) => api<AdminVideoDetail>(`/api/admin/videos/${id}`, { signal }),
    refetchInterval: (q) => {
      const v = q.state.data?.video;
      return v && videoStateOf(v) === 'processing' ? POLL_MS : false;
    },
  });

export const useSummary = () =>
  useQuery({
    queryKey: ['admin', 'summary'],
    queryFn: ({ signal }) => api<Summary>('/api/admin/summary', { signal }),
    refetchInterval: (q) => ((q.state.data?.counts.processing ?? 0) > 0 ? POLL_MS : false),
  });

/** The review queue, oldest first, one page at a time. */
export function useReviewQueue() {
  const query = useInfiniteQuery({
    queryKey: ['admin', 'queue'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: '25' });
      if (pageParam) params.set('cursor', pageParam);
      return api<{ items: QueueItem[]; nextCursor: string | null }>(
        `/api/admin/review-queue?${params}`,
        { signal },
      );
    },
    getNextPageParam: (last) => last.nextCursor,
  });
  return { ...query, items: query.data?.pages.flatMap((page) => page.items) ?? [] };
}

export const useReview = (videoId: string, versionId: string | undefined) =>
  useQuery({
    queryKey: ['admin', 'review', videoId, versionId ?? 'current'],
    queryFn: ({ signal }) =>
      api<ReviewData>(
        `/api/admin/videos/${videoId}/review${versionId ? `?versionId=${versionId}` : ''}`,
        { signal },
      ),
  });

export const useAdminCustomers = () =>
  useQuery({
    queryKey: ['admin', 'customers'],
    queryFn: ({ signal }) =>
      api<{ items: AdminCustomer[] }>('/api/admin/customers', { signal }).then((r) => r.items),
  });

/** Everything an admin screen shows may have changed: refetch it all. */
export const invalidateAdmin = (client: QueryClient) =>
  client.invalidateQueries({ queryKey: ['admin'] });

/** A mutation that refreshes the admin data (and the library, which a publish or archive changes). */
export function useAdminMutation<TVars, TData = unknown>(
  fn: (vars: TVars) => Promise<TData>,
  options: { library?: boolean } = {},
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await invalidateAdmin(client);
      if (options.library) await client.invalidateQueries({ queryKey: ['library'] });
    },
  });
}

/** Where the player gets grants for one version, published or not. */
export const adminGrantSource = (versionId: string): GrantSource => ({
  getGrant: (options) =>
    api(`/api/admin/versions/${encodeURIComponent(versionId)}/playback-grant`, {
      method: 'POST',
      body: options?.native ? { native: true } : {},
    }),
});

export const adminPosterUrl = (versionId: string) => `/api/admin/versions/${versionId}/poster`;

export const STATE_LABEL: Record<VideoStateKey, string> = {
  processing: 'Processing',
  needs_review: 'Needs review',
  new_version_review: 'New version in review',
  failed: 'Failed',
  published: 'Published',
  archived: 'Archived',
};

const ACTION_LABEL: Record<string, string> = {
  'video.update': 'edited a video',
  'video.publish': 'published a video',
  'video.archive': 'archived a video',
  'video.unarchive': 'restored a video',
  'video.delete': 'deleted a video',
  'version.reprocess': 'reprocessed a version',
  'version.analysis_update': 'edited an AI summary',
  'detection.confirm': 'confirmed a customer name',
  'detection.dismiss': 'dismissed a detection',
  'video.customer_flag': 'flagged a video for a newly added customer name',
  'video.rights_update': 'changed the sharing rights of a video',
  'upload.complete': 'uploaded a file',
  'upload.abort': 'cancelled an upload',
  'source.download': 'downloaded a source file',
  'source.delete': 'deleted a source file',
  'share.create': 'created a screening',
  'share.named_ack': 'confirmed a screening that names customers',
  'share.revoke': 'revoked a screening',
  'share.extend': 'extended a screening',
  'share.link_view': 'copied a screening link',
  'share.question_answer': 'answered a viewer question',
  'viewer.verify': 'verified a viewer',
  'viewer.watch_erasure': "erased a viewer's watch history",
  'staff.signin': 'signed in',
  'taxonomy.create': 'added a taxonomy term',
  'taxonomy.update': 'changed a taxonomy term',
  'taxonomy.deactivate': 'deactivated a taxonomy term',
  'taxonomy.delete': 'deleted a taxonomy term',
  'customer.create': 'added a customer',
  'customer.update': 'changed a customer',
  'customer.delete': 'deleted a customer',
  'ignored_org.create': 'added an organisation to the not-a-customer list',
  'ignored_org.delete': 'removed an organisation from the not-a-customer list',
  'user.role_change': 'changed a role',
  'user.disable': 'disabled an account',
  'user.enable': 'enabled an account',
  'user.clear_personal_data': 'cleared personal data',
  'allowed_domain.create': 'allowed a sign-in domain',
  'allowed_domain.delete': 'removed a sign-in domain',
  'settings.update': 'changed a setting',
  'settings.rooms_update': 'changed the screening room policy',
  'privacy.export': 'exported personal data',
  'privacy.erase': 'erased personal data',
  'connection.create': 'added a connection',
  'connection.update': 'changed a connection',
  'connection.enable': 'enabled a connection',
  'connection.disable': 'disabled a connection',
  'connection.credential_replace': 'replaced a connection credential',
  'connection.test': 'tested a connection',
  'connection.allowlist_add': 'allowed a connection host',
  'connection.allowlist_remove': 'removed a connection host',
  'connection.origin_disallowed': 'moved a connection off an allowed host',
  'connection.delete': 'deleted a connection',
  'problem.approve': 'approved a problem template',
  'problem.bind': 'bound a proof to a problem',
  'problem.release': 'released a champion brief',
  'problem.synthetic': 'marked a story synthetic',
  'document.create': 'started a document upload',
  'document.complete': 'finished a document upload',
  'document.bundle_create': 'shared a multi-file document bundle',
  'document.access': 'changed document link access',
  'document.revoke': 'revoked a document link',
  'document.delete': 'permanently deleted a document',
  'document.purge': 'purged document storage',
};

/** The groups the audit log can be filtered by: a label and the action prefix it stands for. */
export const AUDIT_GROUPS: readonly { prefix: string; label: string }[] = [
  { prefix: 'video.', label: 'Videos' },
  { prefix: 'version.', label: 'Versions and summaries' },
  { prefix: 'detection.', label: 'Customer detections' },
  { prefix: 'upload.', label: 'Uploads' },
  { prefix: 'source.', label: 'Source files' },
  { prefix: 'share.', label: 'Screenings' },
  { prefix: 'document.', label: 'Documents' },
  { prefix: 'viewer.', label: 'Viewers' },
  { prefix: 'taxonomy.', label: 'Service lines, offers and use cases' },
  { prefix: 'customer.', label: 'Customers' },
  { prefix: 'ignored_org.', label: 'Not-a-customer list' },
  { prefix: 'user.', label: 'Users' },
  { prefix: 'allowed_domain.', label: 'Sign-in domains' },
  { prefix: 'settings.', label: 'Settings' },
  { prefix: 'privacy.', label: 'Privacy' },
  { prefix: 'connection.', label: 'Connections' },
];

/** `video.publish` -> `published a video`; unknown actions are shown as written. */
export const actionLabel = (action: string): string =>
  ACTION_LABEL[action] ?? action.replace(/[._]/g, ' ');

/** `1 name to decide`, `3 names to decide`. */
export const namesToDecide = (n: number) => `${n} ${n === 1 ? 'name' : 'names'} to decide`;
