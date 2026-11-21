import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { FactCompany } from '@vision/core';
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
  async preview(
    id: string,
    recipients: string[],
  ): Promise<{
    confirmation: string;
    recipients: string[];
    subject: string;
    text: string;
    documentHash: string;
  }> {
    return api(`/api/bids/${id}/send/preview`, { method: 'POST', body: { recipients } });
  },
  async send(
    id: string,
    body: { confirmation: string; recipients: string[] },
  ): Promise<{ sent: string[] }> {
    return api(`/api/bids/${id}/send`, { method: 'POST', body });
  },
  async validate(
    id: string,
    fieldId: string,
    body: { value: string; citation: Record<string, unknown> },
  ): Promise<BidDraft> {
    return api<BidDraft>(`/api/bids/${id}/fields/${fieldId}/validate`, { method: 'POST', body });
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

export function usePreviewBid(id: string) {
  return useMutation({
    mutationFn: (recipients: string[]) => bidsResource.preview(id, recipients),
  });
}

export function useSendBid(id: string) {
  return useMutation({
    mutationFn: (body: { confirmation: string; recipients: string[] }) =>
      bidsResource.send(id, body),
  });
}

export function useValidateField(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { fieldId: string; value: string; citation: Record<string, unknown> }) =>
      bidsResource.validate(id, input.fieldId, { value: input.value, citation: input.citation }),
    onSuccess: () => client.invalidateQueries({ queryKey: [...KEY] }),
  });
}
