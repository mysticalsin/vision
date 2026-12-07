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

export type { ExpiryInput };
