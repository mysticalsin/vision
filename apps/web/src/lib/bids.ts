import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { answerBlock, quoteSpan, type AnswerBlock, type FactCompany } from '@vision/core';
import { ApiError, api } from './api';

export interface BidCitation {
  type: 'fact' | 'knowledge' | 'context' | 'rfp';
  factId?: string;
  itemId?: string;
  chunkId?: string;
  start: number;
  end: number;
  span: string;
}

export interface BidField {
  id: string;
  label: string;
  status: 'filled' | 'empty';
  value: string;
  reason: string | null;
  ownerSection: string;
  rule: string;
  citation: BidCitation | null;
}

export interface BidCoverage {
  filled: number;
  total: number;
}

export interface BidSummary {
  id: string;
  title: string;
  company: FactCompany;
  updatedAt: number;
  coverage: BidCoverage;
}

export interface BidAsset {
  id: string;
  kind: 'image' | 'video';
  name: string;
  mediaType: string;
}

export interface BidDraft {
  bid: {
    id: string;
    title: string;
    company: FactCompany;
    templateId: string;
    templateVersion: number;
    updatedAt: number;
  };
  fields: BidField[];
  coverage: BidCoverage;
  sources: { rfp: string; context: string };
  assets: BidAsset[];
  review: { at: number } | null;
  pastWork?: {
    origin: 'local-sample' | 'spotlight-rev';
    note: string;
    title: string;
    summary: string;
    work: readonly string[];
  };
}

/** Where this bid sits on the way to the three answers. */
export function bidAnswerBlock(draft: BidDraft): AnswerBlock {
  return answerBlock({
    openFields: draft.fields.filter((field) => field.status !== 'filled').length,
    images: draft.assets.filter((asset) => asset.kind === 'image').length,
    videos: draft.assets.filter((asset) => asset.kind === 'video').length,
    reviewed: draft.review !== null,
  });
}

/** A citation for a value that appears in the file or the paste. */
export function citationFor(
  value: string,
  rfp: string,
  context: string,
): { type: 'rfp' | 'context'; start: number; end: number } | null {
  const inFile = quoteSpan(rfp, value);
  if (inFile) return { type: 'rfp', start: inFile.start, end: inFile.end };
  const inPaste = quoteSpan(context, value);
  if (inPaste) return { type: 'context', start: inPaste.start, end: inPaste.end };
  return null;
}

export const bidsResource = {
  name: 'bids',
  async getList(): Promise<{ data: BidSummary[]; total: number }> {
    const body = await api<{ bids: BidSummary[] }>('/api/bids');
    return { data: body.bids, total: body.bids.length };
  },
  async getOne(id: string): Promise<BidDraft> {
    return api<BidDraft>(`/api/bids/${id}`);
  },
  async create(form: FormData): Promise<BidDraft> {
    const res = await fetch('/api/bids', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Vision-Request': '1', Accept: 'application/json' },
      body: form,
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
    return payload as BidDraft;
  },
  async validate(
    id: string,
    fieldId: string,
    body: { value: string; citation: Record<string, unknown> },
  ): Promise<BidDraft> {
    return api<BidDraft>(`/api/bids/${id}/fields/${fieldId}/validate`, { method: 'POST', body });
  },
  async addAsset(id: string, file: File): Promise<BidDraft> {
    const body = new FormData();
    body.set('file', file);
    const res = await fetch(`/api/bids/${encodeURIComponent(id)}/assets`, {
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
    return payload as BidDraft;
  },
  async removeAsset(id: string, assetId: string): Promise<BidDraft> {
    return api<BidDraft>(
      `/api/bids/${encodeURIComponent(id)}/assets/${encodeURIComponent(assetId)}`,
      {
        method: 'DELETE',
      },
    );
  },
  async review(id: string): Promise<{ href: string; reviewedAt: number }> {
    return api(`/api/bids/${encodeURIComponent(id)}/review`, { method: 'POST' });
  },
};

const KEY = ['bids'] as const;

export function useBids() {
  return useQuery({
    queryKey: [...KEY, 'list'],
    retry: false,
    queryFn: () => bidsResource.getList(),
  });
}

export function useBid(id: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: [...KEY, 'one', id],
    retry: false,
    enabled: (options?.enabled ?? true) && id !== '',
    queryFn: () => bidsResource.getOne(id),
  });
}

export function useCreateBid() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (form: FormData) => bidsResource.create(form),
    onSuccess: () => client.invalidateQueries({ queryKey: [...KEY] }),
  });
}

export function useDeleteBid(id: string) {
  const client = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: () => api<void>(`/api/bids/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [...KEY, 'list'] });
    },
  });
}

/**
 * Re-bind after a bid leaves. Cancel the list read, including one that started
 * before the delete and has not landed yet. A payload from that read must not
 * put the row back. When the list is already cached, drop `id` from it. When
 * it is not, start a new read so the page does not stay on Loading.
 */
export function rebindDeletedBidCache(client: QueryClient, id: string): void {
  const key = [...KEY, 'list'];
  const cached = client.getQueryData(key);
  void client.cancelQueries({ queryKey: key });
  if (cached !== undefined) {
    client.setQueryData<{ data: BidSummary[]; total: number }>(key, (current) => {
      if (!current) return current;
      const data = current.data.filter((bid) => bid.id !== id);
      if (data.length === current.data.length) return current;
      return { data, total: data.length };
    });
    return;
  }
  void client.invalidateQueries({ queryKey: key });
}

export function useValidateField(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { fieldId: string; value: string; citation: Record<string, unknown> }) =>
      bidsResource.validate(id, input.fieldId, { value: input.value, citation: input.citation }),
    onSuccess: () => client.invalidateQueries({ queryKey: [...KEY] }),
  });
}

export function useAddBidAsset(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => bidsResource.addAsset(id, file),
    onSuccess: () => client.invalidateQueries({ queryKey: [...KEY] }),
  });
}

export function useRemoveBidAsset(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (assetId: string) => bidsResource.removeAsset(id, assetId),
    onSuccess: () => client.invalidateQueries({ queryKey: [...KEY] }),
  });
}

export function useReviewBid(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => bidsResource.review(id),
    onSuccess: (result) => {
      client.setQueryData<BidDraft>([...KEY, 'one', id], (current) =>
        current ? { ...current, review: { at: result.reviewedAt } } : current,
      );
      void client.invalidateQueries({ queryKey: [...KEY, 'list'] });
    },
  });
}
