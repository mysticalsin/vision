import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, ApiError, isClientError, isTimedOutError } from './api';
import type { LibraryFilters } from './filters';

export type Section = 'customers' | 'anonymised';

/** A library tile: what `GET /api/library` returns for each published video. */
export interface VideoCard {
  id: string;
  title: string;
  section: Section | null;
  posterUrl: string | null;
  durationMs: number | null;
  serviceLine: { id: string; name: string } | null;
  offer: { id: string; name: string } | null;
  language: string | null;
  customers: { id: string; name: string }[];
  /** Names past the three on a card or the hero. Absent means none. */
  customerOverflow?: number;
  ownerName: string | null;
  publishedAt: number | null;
}

export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface ChapterItem {
  startMs: number;
  title: string;
}

export interface VideoDetail extends VideoCard {
  description: string | null;
  summary: string | null;
  chapters: ChapterItem[];
  transcript: TranscriptSegment[];
  useCases: { id: string; name: string }[];
}

export interface Term {
  id: string;
  name: string;
}

export interface Taxonomy {
  serviceLines: Term[];
  offers: Term[];
  useCases: Term[];
  languages: string[];
  owners: Term[];
}

export interface CustomerSummary {
  id: string;
  name: string;
  videoCount: number;
}

export interface SearchHit {
  video: VideoCard;
  snippet: string;
  ms: number | null;
  kind: string;
  score: number;
}

interface LibraryPage {
  items: VideoCard[];
  nextCursor: string | null;
}

const queryString = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
};

export interface ListOptions {
  section?: Section;
  filters?: LibraryFilters;
  limit?: number;
}

const listPath = (options: ListOptions, cursor?: string | null) =>
  `/api/library${queryString({ ...options.filters, section: options.section, limit: options.limit, cursor: cursor ?? undefined })}`;

export interface LibraryRails {
  latest: VideoCard[];
  serviceLines: { id: string; name: string; items: VideoCard[] }[];
  customers: VideoCard[];
  anonymised: VideoCard[];
}

/** Every home rail in one request. */
export function useLibraryRails(enabled = true) {
  return useQuery({
    queryKey: ['library', 'rails'],
    queryFn: ({ signal }) => api<LibraryRails>('/api/library/rails', { signal }),
    enabled,
  });
}

/** The newest `limit` videos for a rail or the hero. */
export function useVideoList(options: ListOptions, enabled = true) {
  return useQuery({
    queryKey: ['library', 'list', options],
    queryFn: ({ signal }) => api<LibraryPage>(listPath(options), { signal }),
    enabled,
  });
}

/** A filtered grid with "Load more": every page so far, flattened. */
export function useVideoGrid(options: ListOptions) {
  const query = useInfiniteQuery({
    queryKey: ['library', 'grid', options],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api<LibraryPage>(listPath(options, pageParam), { signal }),
    getNextPageParam: (last) => last.nextCursor,
    // Changing a filter keeps the old grid on screen (dimmed) until the new one arrives.
    placeholderData: keepPreviousData,
  });
  return { ...query, items: query.data?.pages.flatMap((p) => p.items) ?? [] };
}

export const useTaxonomy = (enabled = true) =>
  useQuery({
    queryKey: ['library', 'taxonomy'],
    queryFn: ({ signal }) => api<Taxonomy>('/api/taxonomy', { signal }),
    staleTime: 5 * 60_000,
    enabled,
  });

/** The customer filter and the customer page need every name. Pages stay at the server's hard maximum. */
const CUSTOMER_FETCH_LIMIT = 100;

export const useCustomers = () =>
  useQuery({
    queryKey: ['library', 'customers'],
    queryFn: async ({ signal }) => {
      const items: CustomerSummary[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 200; page++) {
        const res = await api<{ items: CustomerSummary[]; nextCursor: string | null }>(
          `/api/library/customers${queryString({ limit: CUSTOMER_FETCH_LIMIT, cursor })}`,
          { signal },
        );
        items.push(...res.items);
        if (!res.nextCursor || seen.has(res.nextCursor)) break;
        seen.add(res.nextCursor);
        cursor = res.nextCursor;
      }
      return items;
    },
  });

/** Never retries a 4xx: an unknown or unpublished video is a plain "not found". */
const retryServerErrors = (count: number, error: unknown) =>
  !isClientError(error) && !isTimedOutError(error) && count < 2;

export const useVideo = (id: string) =>
  useQuery({
    queryKey: ['video', id],
    queryFn: ({ signal }) => api<VideoDetail>(`/api/videos/${encodeURIComponent(id)}`, { signal }),
    retry: retryServerErrors,
  });

export interface VideoCardResult {
  data: VideoCard | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
}

/** The card batch ignores order, so a reorder is the same request and the rows stay put. */
function cardsCacheKey(ids: readonly string[]): string {
  return [...new Set(ids)].sort().join(',');
}

/**
 * Cards for a share, one request. Rows stay in the order of `ids`. A missing id,
 * once that request has settled, is a 404 (unpublished or unknown) and carries no
 * transcript. Reordering does not fetch again. Adding or removing an id keeps the
 * cards already on screen. This does not fill the `useVideo` cache: that query is
 * the full detail.
 */
export function useVideos(ids: readonly string[]): VideoCardResult[] {
  const key = cardsCacheKey(ids);
  const query = useQuery({
    queryKey: ['videos', 'cards', key],
    enabled: key.length > 0,
    retry: retryServerErrors,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      api<{ items: VideoCard[] }>(
        `/api/videos/cards?ids=${key
          .split(',')
          .map((id) => encodeURIComponent(id))
          .join(',')}`,
        { signal },
      ),
  });
  if (ids.length === 0) return [];
  const byId = new Map(query.data?.items.map((card) => [card.id, card]) ?? []);
  // Placeholder data is the previous set. An id that is not in it yet is still loading,
  // not unpublished. A settled response that omits an id is the 404.
  const confirmed = query.isSuccess && !query.isPlaceholderData;
  return ids.map((id) => {
    const data = byId.get(id);
    const missing = confirmed && data === undefined;
    return {
      data,
      isPending: data === undefined && !missing && !query.isError,
      isError: query.isError || missing,
      error: query.isError
        ? query.error
        : missing
          ? new ApiError(404, 'not_found', 'Video not found')
          : null,
      refetch: () => query.refetch(),
    };
  });
}

/**
 * Titles and availability for a list of video ids. A 4xx (unpublished, deleted) makes a video `unavailable`; any other
 * failure (network, 5xx) makes it `failed`, which `retry` tries again: a hiccup is not "no longer available".
 */
export function useVideoTitles(ids: readonly string[]) {
  const results = useVideos(ids);
  const byId = new Map(ids.map((id, i) => [id, results[i]] as const));
  const gone = (id: string) => {
    const r = byId.get(id);
    return !!r && !r.data && isClientError(r.error);
  };
  return {
    titleOf: (id: string) => byId.get(id)?.data?.title ?? 'A video',
    loading: results.some((r) => r.isPending),
    unavailable: ids.filter(gone),
    failed: ids.filter((id) => {
      const r = byId.get(id);
      return !!r && !r.data && r.isError && !gone(id);
    }),
    retry: () => results.forEach((r) => r.isError && void r.refetch()),
  };
}

export const useSearch = (q: string) =>
  useQuery<SearchHit[]>({
    queryKey: ['library', 'search', q],
    queryFn: ({ signal }) =>
      api<{ items: SearchHit[] }>(`/api/search${queryString({ q, limit: 30 })}`, { signal }).then(
        (r) => r.items,
      ),
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
  });

/** Names for a card or the hero. Extra names are plain text, never another customer. */
export function customerLine(video: {
  customers: readonly { name: string }[];
  customerOverflow?: number;
}): string {
  const names = video.customers.map((customer) => customer.name).join(', ');
  const extra = video.customerOverflow ?? 0;
  if (extra <= 0) return names;
  return names ? `${names}, +${extra} more` : `+${extra} more`;
}

export const videoPath = (id: string, atMs?: number | null) =>
  typeof atMs === 'number' && atMs >= 0 ? `/videos/${id}?t=${Math.round(atMs)}` : `/videos/${id}`;
