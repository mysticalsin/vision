import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { FactCompany, FactKind, Section } from '@vision/core';
import { ApiError, api } from './api';

export interface CompanyFact {
  id: string;
  company: FactCompany;
  kind: FactKind;
  subject: string;
  value: string;
  source: string;
  ownerSection: Section;
  verifiedAt: number | null;
  reviewDueAt: number;
  overdue: boolean;
  updatedAt: number;
}

export interface FactRevision {
  previousValue: string;
  changedAt: number;
  changedBy: { id: string; email: string | null };
}

export interface FactDraftInput {
  company: FactCompany;
  kind: FactKind;
  subject: string;
  value: string;
  source: string;
  ownerSection: Section;
  reviewDueAt: number;
}

export interface FactPatchInput {
  value?: string;
  source?: string;
  reviewDueAt?: number;
}

/** One resource. The server decides who may see or change a fact. */
export const factsResource = {
  name: 'facts',
  async getList(): Promise<{ data: CompanyFact[]; total: number }> {
    const body = await api<{ facts: CompanyFact[] }>('/api/bids/facts');
    return { data: body.facts, total: body.facts.length };
  },
  async getOverdue(): Promise<{ data: CompanyFact[] }> {
    const body = await api<{ facts: CompanyFact[] }>('/api/bids/facts/overdue');
    return { data: body.facts };
  },
  async getOne(id: string): Promise<{ data: CompanyFact; revisions: FactRevision[] }> {
    const body = await api<{ fact: CompanyFact; revisions: FactRevision[] }>(
      `/api/bids/facts/${encodeURIComponent(id)}`,
    );
    return { data: body.fact, revisions: body.revisions };
  },
  async create(draft: FactDraftInput): Promise<{ data: CompanyFact }> {
    const body = await api<{ fact: CompanyFact }>('/api/bids/facts', {
      method: 'POST',
      body: draft,
    });
    return { data: body.fact };
  },
  async update(id: string, patch: FactPatchInput): Promise<{ data: CompanyFact }> {
    const body = await api<{ fact: CompanyFact }>(`/api/bids/facts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: patch,
    });
    return { data: body.fact };
  },
  async verify(id: string): Promise<{ data: CompanyFact }> {
    const body = await api<{ fact: CompanyFact }>(
      `/api/bids/facts/${encodeURIComponent(id)}/verify`,
      { method: 'POST' },
    );
    return { data: body.fact };
  },
};

const KEY = ['facts'] as const;

/** The row to focus after `id` leaves the register: the next one, else the previous, else none. */
export function focusFactAfterDelete(client: QueryClient, id: string): string | null {
  const list = client.getQueryData<{ data: CompanyFact[] }>([...KEY, 'list'])?.data ?? [];
  const overdue = client.getQueryData<{ data: CompanyFact[] }>([...KEY, 'overdue'])?.data ?? [];
  const overdueIds = new Set(overdue.map((fact) => fact.id));
  const order = [...overdue, ...list.filter((fact) => !overdueIds.has(fact.id))];
  const index = order.findIndex((fact) => fact.id === id);
  if (index < 0) return null;
  return order[index + 1]?.id ?? order[index - 1]?.id ?? null;
}

export function useFacts() {
  return useQuery({
    queryKey: [...KEY, 'list'],
    retry: false,
    queryFn: () => factsResource.getList(),
  });
}

export function useOverdueFacts() {
  return useQuery({
    queryKey: [...KEY, 'overdue'],
    retry: false,
    queryFn: () => factsResource.getOverdue(),
  });
}

export function useFact(id: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: [...KEY, 'one', id],
    retry: false,
    enabled: (options?.enabled ?? true) && id !== '',
    queryFn: () => factsResource.getOne(id),
  });
}

export function useCreateFact() {
  const client = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (draft: FactDraftInput) => factsResource.create(draft),
    onSuccess: () => client.invalidateQueries({ queryKey: [...KEY] }),
  });
}

export function useUpdateFact(id: string) {
  const client = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (patch: FactPatchInput) => factsResource.update(id, patch),
    onSuccess: () => client.invalidateQueries({ queryKey: [...KEY] }),
  });
}

export function useVerifyFact(id: string) {
  const client = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: () => factsResource.verify(id),
    onSuccess: () => client.invalidateQueries({ queryKey: [...KEY] }),
  });
}

export function useDeleteFact(id: string) {
  const client = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: () => api<void>(`/api/bids/facts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [...KEY, 'list'] });
      void client.invalidateQueries({ queryKey: [...KEY, 'overdue'] });
    },
  });
}

/**
 * Re-bind after a fact leaves. Cancel the list and overdue reads, then drop `id`
 * from both caches. A payload still in flight cannot put the row back.
 */
export function rebindDeletedFactCaches(client: QueryClient, id: string): void {
  void client.cancelQueries({ queryKey: [...KEY, 'list'] });
  void client.cancelQueries({ queryKey: [...KEY, 'overdue'] });
  client.setQueryData<{ data: CompanyFact[]; total: number }>([...KEY, 'list'], (current) => {
    if (!current) return current;
    const data = current.data.filter((fact) => fact.id !== id);
    if (data.length === current.data.length) return current;
    return { data, total: data.length };
  });
  client.setQueryData<{ data: CompanyFact[] }>([...KEY, 'overdue'], (current) => {
    if (!current) return current;
    const data = current.data.filter((fact) => fact.id !== id);
    if (data.length === current.data.length) return current;
    return { data };
  });
}

/** A load failure the reader can act on. A 500 stays plain. */
export function loadFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return 'Not found';
    if (error.status === 403) return 'You do not have access to do that.';
  }
  return 'Could not load';
}

/** A save failure. Validation text is kept. A 500 or a dropped connection is plain. */
export function saveFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return error.message;
    if (error.status >= 500) return 'Could not save. Try again.';
    if (error.status === 403) return 'You do not have access to do that.';
    if (error.status === 404) return 'Not found';
    return error.message;
  }
  return 'Could not save. Try again.';
}

/** A delete failure. A 500 stays plain. A dropped connection can be tried again. */
export function deleteFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return error.message;
    if (error.status >= 500) return 'Could not delete. Try again.';
    if (error.status === 403) return 'You do not have access to do that.';
    if (error.status === 404) return 'Not found';
    return error.message;
  }
  return 'Could not delete. Try again.';
}

export function dayToEpoch(day: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const epoch = Date.UTC(year, month - 1, date);
  const check = new Date(epoch);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== date
  ) {
    return null;
  }
  return epoch;
}

/** A calendar day, or a stand-in when the instant cannot be formatted. Never throws. */
export function epochToDay(epoch: number): string {
  if (typeof epoch !== 'number' || !Number.isFinite(epoch)) return 'Unknown date';
  const date = new Date(epoch);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  try {
    const day = date.toISOString().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : 'Unknown date';
  } catch {
    return 'Unknown date';
  }
}
