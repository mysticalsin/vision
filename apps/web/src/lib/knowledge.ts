import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from './api';

export interface KnowledgeProvenance {
  adapter: 'upload' | 'mcp' | 'graph';
  tenantId: string;
  sourceId: string;
  locator: {
    adapter: string;
    filename?: string;
    mediaType?: string;
    byteSize?: number;
    ocr?: {
      derived: true;
      confidence: number;
      corrected: boolean;
      low: boolean;
      language: string | null;
      script: string | null;
      pages: {
        page: number;
        confidence: number;
        language?: string | null;
        script?: string | null;
      }[];
    };
  };
  title: string;
  webUrl: string | null;
  author: string | null;
  sourceModifiedAt: number | null;
  retrievedAt: number;
  retrievedBy: string;
  contentSha256: string;
  rights: {
    status: string;
    audience: string | null;
    channels: string[];
    expiresAt: number | null;
    reviewDueAt: number | null;
  };
  confidentiality: string;
  region: string | null;
}

export interface KnowledgeItem {
  id: string;
  /** The uploader. Present on items the API returns. */
  ownerId?: string;
  title: string;
  kind: string;
  label: string;
  confidentiality: string;
  region: string | null;
  client: string | null;
  sector: string | null;
  year: number | null;
  provenance: KnowledgeProvenance;
}

export interface KnowledgeHit {
  item: KnowledgeItem;
  snippet: string;
  text: string;
  location: {
    itemId: string;
    chunkId: string;
    start: number;
    end: number;
    provenance: KnowledgeProvenance;
  };
}

export interface KnowledgeUploadFields {
  title: string;
  kind: string;
  label: string;
  confidentiality: string;
  region: string;
  client: string;
  sector: string;
  year: string;
  ocrText?: string;
  ocrConfidence?: string;
  ocrPages?: string;
  ocrCorrected?: string;
  ocrLanguage?: string;
  ocrScript?: string;
}

/** One sentence for the pages under the recognition cutoff. */
export function lowPageSentence(pages: readonly number[]): string {
  if (pages.length === 0) return '';
  const label =
    pages.length === 1
      ? `Page ${pages[0]}`
      : `Pages ${pages.slice(0, -1).join(', ')} and ${pages[pages.length - 1]}`;
  return `${label} may be misread. Check the text before using it.`;
}

/**
 * One resource. List and show need `source.read`. Create and delete need `source.write`.
 * The server calls `can`. This client does not decide access.
 * Shaped like a data provider: getList, getOne, create, deleteOne. No Refine package.
 */
export const knowledgeResource = {
  name: 'knowledge',
  async getList(): Promise<{ data: KnowledgeItem[]; total: number }> {
    const body = await api<{ items: KnowledgeItem[] }>('/api/admin/knowledge/items');
    const data = body.items;
    return { data, total: data.length };
  },
  async getOne(
    id: string,
  ): Promise<{ data: KnowledgeItem; preview: string; previewTruncated: boolean }> {
    const body = await api<{ item: KnowledgeItem; preview: string; previewTruncated?: boolean }>(
      `/api/admin/knowledge/items/${id}`,
    );
    return {
      data: body.item,
      preview: body.preview,
      previewTruncated: body.previewTruncated === true,
    };
  },
  async create(
    file: File,
    fields: KnowledgeUploadFields,
  ): Promise<{ data: KnowledgeItem; created: boolean }> {
    const body = new FormData();
    body.set('file', file);
    for (const [key, value] of Object.entries(fields)) {
      if (value !== '') body.set(key, value);
    }
    const res = await fetch('/api/admin/knowledge/items', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Vision-Request': '1', Accept: 'application/json' },
      body,
    });
    const text = await res.text();
    const payload = text ? (JSON.parse(text) as unknown) : undefined;
    if (!res.ok) {
      const error = (payload as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new ApiError(
        res.status,
        error?.code ?? `http_${res.status}`,
        error?.message || 'Something went wrong. Try again.',
      );
    }
    const created = payload as { created: boolean; item: KnowledgeItem };
    return { data: created.item, created: created.created };
  },
  async deleteOne(id: string): Promise<void> {
    await api<void>(`/api/admin/knowledge/items/${id}`, { method: 'DELETE' });
  },
  async search(params: URLSearchParams): Promise<{ data: KnowledgeHit[] }> {
    const body = await api<{ hits: KnowledgeHit[] }>(`/api/admin/knowledge/search?${params}`);
    return { data: body.hits };
  },
};

const RESOURCE_KEY = ['knowledge'] as const;

export function useKnowledgeItems() {
  return useQuery({
    queryKey: [...RESOURCE_KEY, 'list'],
    retry: false,
    queryFn: () => knowledgeResource.getList(),
  });
}

export function useKnowledgeItem(id: string) {
  return useQuery({
    queryKey: [...RESOURCE_KEY, 'one', id],
    retry: false,
    queryFn: () => knowledgeResource.getOne(id),
  });
}

export function useKnowledgeSearch(params: URLSearchParams, enabled: boolean) {
  const query = params.toString();
  return useQuery({
    queryKey: [...RESOURCE_KEY, 'search', query],
    enabled,
    retry: false,
    queryFn: () => knowledgeResource.search(params),
  });
}

export function useDeleteKnowledge() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => knowledgeResource.deleteOne(id),
    onSuccess: () => {
      // Do not invalidate the open item. That refetches it while this page is still mounted,
      // the item is already gone, and the server answers 404, which this page shows as "Not found".
      void client.invalidateQueries({ queryKey: [...RESOURCE_KEY, 'list'] });
      void client.invalidateQueries({ queryKey: [...RESOURCE_KEY, 'search'] });
    },
  });
}
