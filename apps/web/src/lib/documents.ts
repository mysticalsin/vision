import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DocumentFileMeta, DocumentPreviewKind, DocumentSafety } from '@vision/core';
import { api, isClientError } from './api';
import type { ExpiryInput } from './shares';

export type DocumentAccess = 'email' | 'public';
export type { DocumentFileMeta, DocumentPreviewKind, DocumentSafety };

export interface DocumentFileEntry {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  preview: boolean;
  previewKind?: DocumentPreviewKind;
  fileType?: DocumentFileMeta;
  safety?: DocumentSafety;
}

export interface DocumentListItem {
  id: string;
  title: string;
  filename: string;
  contentType: string;
  size: number;
  totalSize?: number;
  fileCount?: number;
  files?: DocumentFileEntry[];
  createdAt: number;
  shareId: string | null;
  accessMode: DocumentAccess;
  expiresAt: number | null;
  revokedAt: number | null;
  status: 'active' | 'expired' | 'revoked';
  url: string | null;
  preview: boolean;
  previewKind?: DocumentPreviewKind;
  fileType?: DocumentFileMeta;
  safety?: DocumentSafety;
}

export interface DocumentDetail {
  id: string;
  title: string;
  filename: string;
  contentType: string;
  size: number;
  totalSize?: number;
  fileCount?: number;
  files?: DocumentFileEntry[];
  status: 'uploading' | 'ready' | 'aborted';
  createdAt: number;
  message: string | null;
  preview: boolean;
  previewKind?: DocumentPreviewKind;
  fileType?: DocumentFileMeta;
  safety?: DocumentSafety;
  share: {
    id: string;
    url: string | null;
    accessMode: DocumentAccess;
    expiresAt: number | null;
    revokedAt: number | null;
    status: 'active' | 'expired' | 'revoked';
  } | null;
  viewers: { email: string; firstVerifiedAt: number; lastSeenAt: number }[];
}

export interface PublicDocument {
  state: 'open';
  access: DocumentAccess;
  title: string;
  filename: string;
  contentType: string;
  size: number;
  totalSize?: number;
  fileCount?: number;
  files?: DocumentFileEntry[];
  message: string | null;
  expiresAt: number | null;
  sender: { name: string; email: string };
  viewerEmail: string | null;
  preview: boolean;
  previewKind?: DocumentPreviewKind;
  fileType?: DocumentFileMeta;
  safety?: DocumentSafety;
}

const KEY = ['documents'] as const;

export function useDocumentList() {
  return useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => api<{ items: DocumentListItem[] }>('/api/documents', { signal }),
  });
}

export function useDocument(id: string) {
  return useQuery({
    queryKey: [...KEY, id],
    queryFn: ({ signal }) =>
      api<DocumentDetail>(`/api/documents/${encodeURIComponent(id)}`, { signal }),
    retry: (count, error) => !isClientError(error) && count < 2,
  });
}

export function useSetDocumentAccess(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (access: DocumentAccess) =>
      api<{ id: string; accessMode: DocumentAccess }>(`/api/documents/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { access },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: KEY }),
  });
}

export function useRevokeDocument(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<{ id: string; revokedAt: number }>(`/api/documents/${encodeURIComponent(id)}/revoke`, {
        method: 'POST',
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: KEY }),
  });
}

export function usePublicDocument(token: string) {
  return useQuery({
    queryKey: ['public-document', token],
    queryFn: ({ signal }) =>
      api<PublicDocument>(`/api/public/files/${encodeURIComponent(token)}`, { signal }),
    retry: false,
  });
}

export type AdminDocumentStatus = 'active' | 'expired' | 'revoked' | 'uploading';
export type AdminDocumentFilter =
  'all' | 'active' | 'reclaimable' | 'expired' | 'revoked' | 'uploading';
export type AdminDocumentSort = 'size_desc' | 'size_asc' | 'newest' | 'oldest';

export interface AdminDocumentItem {
  id: string;
  title: string;
  filename: string;
  contentType: string;
  size: number;
  totalSize: number;
  fileCount: number;
  files: DocumentFileEntry[];
  documentStatus: 'uploading' | 'ready' | 'aborted';
  status: AdminDocumentStatus;
  reclaimable: boolean;
  accessMode: DocumentAccess;
  createdAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
  shareId: string | null;
  url: string | null;
  viewerCount: number;
  owner: { id: string; name: string | null; email: string };
  fileType: DocumentFileMeta;
  safety: DocumentSafety;
  previewKind: DocumentPreviewKind;
  preview: boolean;
}

export interface AdminDocumentsSummary {
  totalBytes: number;
  totalFiles: number;
  totalShares: number;
  activeCount: number;
  activeBytes: number;
  expiredCount: number;
  expiredBytes: number;
  revokedCount: number;
  revokedBytes: number;
  uploadingCount: number;
  uploadingBytes: number;
  reclaimableCount: number;
  reclaimableBytes: number;
  byCategory: { category: string; label: string; files: number; bytes: number }[];
}

export interface AdminDocumentsResponse {
  summary: AdminDocumentsSummary;
  items: AdminDocumentItem[];
}

export interface DeleteDocumentResult {
  deletedIds: string[];
  deletedFiles: number;
  freedBytes: number;
  shareDeleted: boolean;
}

export interface PurgeDocumentsResult {
  deletedShares: number;
  deletedFiles: number;
  freedBytes: number;
  deletedIds: string[];
}

const ADMIN_KEY = ['admin', 'documents'] as const;

export function useAdminDocuments(filters: {
  status?: AdminDocumentFilter;
  creator?: string;
  q?: string;
  sort?: AdminDocumentSort;
}) {
  const params = new URLSearchParams();
  if (filters.status && filters.status !== 'all') params.set('status', filters.status);
  if (filters.creator) params.set('creator', filters.creator);
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  if (filters.sort && filters.sort !== 'size_desc') params.set('sort', filters.sort);
  const qs = params.toString();
  return useQuery({
    queryKey: [...ADMIN_KEY, filters],
    queryFn: ({ signal }) =>
      api<AdminDocumentsResponse>(`/api/admin/documents${qs ? `?${qs}` : ''}`, { signal }),
  });
}

export function useDeleteDocument() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, scope = 'bundle' }: { id: string; scope?: 'bundle' | 'file' }) =>
      api<DeleteDocumentResult>(
        `/api/admin/documents/${encodeURIComponent(id)}${scope === 'file' ? '?scope=file' : ''}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ADMIN_KEY });
      void client.invalidateQueries({ queryKey: KEY });
    },
  });
}

export function usePurgeDocuments() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { mode: 'reclaimable' } | { mode: 'selected'; ids: string[] }) =>
      api<PurgeDocumentsResult>('/api/admin/documents/purge', {
        method: 'POST',
        body,
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ADMIN_KEY });
      void client.invalidateQueries({ queryKey: KEY });
    },
  });
}

export type { ExpiryInput };
