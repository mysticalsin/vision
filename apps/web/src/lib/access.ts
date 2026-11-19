import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SECTIONS, type Section } from '@vision/core';
import { api } from './api';

export { SECTIONS };
export type { Section };

export interface MappingEntry {
  kind: 'location' | 'team' | 'powerbi';
  value: string;
  region: string;
}

export interface Mapping {
  version: number;
  directorGroup: string;
  entries: MappingEntry[];
}

export interface AccessRole {
  id: string;
  name: string;
  system: boolean;
  sections: Section[];
}

export interface ReviewRow {
  id: string;
  userId: string;
  reason: string;
  status: string;
  exceptionRegions: string[] | null;
  exceptionExpiresAt: number | null;
  resolutionReason: string | null;
}

export interface DecisionRow {
  id: string;
  userId: string;
  inputs: unknown;
  mappingVersion: number;
  result: unknown;
  reason: string | null;
  computedAt: number;
}

const KEY = ['admin', 'access'] as const;

export function useMapping() {
  return useQuery({
    queryKey: [...KEY, 'mapping'],
    queryFn: ({ signal }) => api<Mapping>('/api/admin/access/mapping', { signal }),
  });
}

export function useSaveMapping() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { directorGroup: string; entries: MappingEntry[]; reason: string }) =>
      api<Mapping>('/api/admin/access/mapping', { method: 'PUT', body }),
    onSuccess: (mapping) => client.setQueryData([...KEY, 'mapping'], mapping),
  });
}

export function useReviews() {
  return useQuery({
    queryKey: [...KEY, 'reviews'],
    queryFn: ({ signal }) =>
      api<{ items: ReviewRow[] }>('/api/admin/access/reviews', { signal }).then((r) => r.items),
  });
}

export function useResolveReview() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      reason: string;
      exceptionRegions?: string[];
      exceptionDays?: number;
    }) => {
      const { id, ...body } = input;
      return api(`/api/admin/access/reviews/${id}/resolve`, { method: 'POST', body });
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: [...KEY, 'reviews'] }),
  });
}

export function useDecisions(userId: string) {
  return useQuery({
    queryKey: [...KEY, 'decisions', userId],
    enabled: userId.length > 0,
    queryFn: ({ signal }) =>
      api<{ items: DecisionRow[] }>(
        `/api/admin/access/decisions?userId=${encodeURIComponent(userId)}`,
        { signal },
      ).then((r) => r.items),
  });
}

export function useAccessRoles() {
  return useQuery({
    queryKey: [...KEY, 'roles'],
    queryFn: ({ signal }) =>
      api<{ items: AccessRole[] }>('/api/admin/access/roles', { signal }).then((r) => r.items),
  });
}

export function useCreateRole() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; reason: string; sections?: Section[] }) =>
      api('/api/admin/access/roles', { method: 'POST', body }),
    onSuccess: () => void client.invalidateQueries({ queryKey: [...KEY, 'roles'] }),
  });
}

export function useUpdateRole() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; name?: string; sections?: Section[]; reason: string }) => {
      const { id, ...body } = input;
      return api(`/api/admin/access/roles/${id}`, { method: 'PUT', body });
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: [...KEY, 'roles'] }),
  });
}

export function useDeleteRole() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; reason: string }) =>
      api(`/api/admin/access/roles/${input.id}`, {
        method: 'DELETE',
        body: { reason: input.reason },
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: [...KEY, 'roles'] }),
  });
}

export function useSetUserRoles() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      roleIds: string[];
      reason: string;
      jobTitle?: string;
    }) => {
      const { id, ...body } = input;
      return api(`/api/admin/access/users/${id}/roles`, { method: 'PUT', body });
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
}
