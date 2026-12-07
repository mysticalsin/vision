import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearToasts } from '@/components/ui/toast';
import { json, renderRoutes } from '../../../test/helpers';
import AdminDocumentsPage from './documents';

const payload = {
  summary: {
    totalBytes: 120_586_240,
    totalFiles: 3,
    totalShares: 2,
    activeCount: 1,
    activeBytes: 87_031_808,
    expiredCount: 0,
    expiredBytes: 0,
    revokedCount: 1,
    revokedBytes: 33_554_432,
    uploadingCount: 0,
    uploadingBytes: 0,
    reclaimableCount: 1,
    reclaimableBytes: 33_554_432,
    byCategory: [
      { category: 'installer', label: 'Installers & Executables', files: 2, bytes: 118_489_088 },
      { category: 'document', label: 'Documents & PDFs', files: 1, bytes: 2_097_152 },
    ],
  },
  items: [
    {
      id: 'd-bundle',
      title: 'Release Kit v2.0',
      filename: 'Vision-2.0.dmg',
      contentType: 'application/x-apple-diskimage',
      size: 84_934_656,
      totalSize: 87_031_808,
      fileCount: 2,
      files: [
        {
          id: 'd-bundle',
          filename: 'Vision-2.0.dmg',
          contentType: 'application/x-apple-diskimage',
          size: 84_934_656,
          preview: false,
          previewKind: 'none',
          fileType: { extension: 'dmg', label: 'macOS Disk Image', category: 'installer' },
          safety: {
            level: 'executable',
            label: 'Executable file',
            detail: 'macOS Disk Image — download only; run only if you trust the sender.',
            verified: false,
            mismatch: false,
          },
        },
        {
          id: 'd-notes',
          filename: 'release-notes.pdf',
          contentType: 'application/pdf',
          size: 2_097_152,
          preview: true,
          previewKind: 'pdf',
          fileType: { extension: 'pdf', label: 'PDF Document', category: 'document' },
          safety: {
            level: 'safe',
            label: 'Standard file',
            detail: 'Non-executable standard format.',
            verified: false,
            mismatch: false,
          },
        },
      ],
      documentStatus: 'ready',
      status: 'active',
      reclaimable: false,
      accessMode: 'public',
      createdAt: Date.UTC(2026, 11, 6),
      expiresAt: null,
      revokedAt: null,
      shareId: 's-1',
      url: 'https://vision.example/files/tok-1',
      viewerCount: 2,
      owner: { id: 'u1', name: 'Ada Lovelace', email: 'ada@mantu.com' },
      fileType: { extension: 'dmg', label: 'macOS Disk Image', category: 'installer' },
      safety: {
        level: 'executable',
        label: 'Includes executable',
        detail: '1 of 2 files is an executable or installer.',
        verified: false,
        mismatch: false,
      },
      previewKind: 'none',
      preview: false,
    },
    {
      id: 'd-old',
      title: 'Old Installer',
      filename: 'OldSetup.exe',
      contentType: 'application/octet-stream',
      size: 33_554_432,
      totalSize: 33_554_432,
      fileCount: 1,
      files: [
        {
          id: 'd-old',
          filename: 'OldSetup.exe',
          contentType: 'application/octet-stream',
          size: 33_554_432,
          preview: false,
          previewKind: 'none',
          fileType: { extension: 'exe', label: 'Windows Executable', category: 'installer' },
          safety: {
            level: 'executable',
            label: 'Executable file',
            detail: 'Windows Executable — download only.',
            verified: false,
            mismatch: false,
          },
        },
      ],
      documentStatus: 'ready',
      status: 'revoked',
      reclaimable: true,
      accessMode: 'email',
      createdAt: Date.UTC(2026, 10, 1),
      expiresAt: null,
      revokedAt: Date.UTC(2026, 10, 2),
      shareId: 's-2',
      url: 'https://vision.example/files/tok-2',
      viewerCount: 0,
      owner: { id: 'u2', name: 'Grace Hopper', email: 'grace@mantu.com' },
      fileType: { extension: 'exe', label: 'Windows Executable', category: 'installer' },
      safety: {
        level: 'executable',
        label: 'Executable file',
        detail: 'Windows Executable — download only.',
        verified: false,
        mismatch: false,
      },
      previewKind: 'none',
      preview: false,
    },
  ],
};

describe('AdminDocumentsPage storage management', () => {
  beforeEach(() => {
    clearToasts();
    vi.unstubAllGlobals();
  });

  it('displays storage breakdown, expands bundle files, deletes a single file, and reclaims expired/revoked space', async () => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.includes('/api/admin/users')) return json({ items: [] });
        if (method === 'DELETE' && url.includes('/api/admin/documents/')) {
          calls.push({ method, url });
          return json({
            deletedIds: ['d-notes'],
            deletedFiles: 1,
            freedBytes: 2_097_152,
            shareDeleted: false,
          });
        }
        if (method === 'POST' && url.endsWith('/api/admin/documents/purge')) {
          calls.push({ method, url, body: JSON.parse(String(init?.body)) });
          return json({
            deletedShares: 1,
            deletedFiles: 1,
            freedBytes: 33_554_432,
            deletedIds: ['d-old'],
          });
        }
        return json(payload);
      }),
    );

    const user = userEvent.setup();
    renderRoutes(
      [{ path: '/admin/documents', element: <AdminDocumentsPage /> }],
      ['/admin/documents'],
    );

    expect(await screen.findByText('Release Kit v2.0')).toBeVisible();
    expect(screen.getByText('Documents & storage')).toBeVisible();
    expect(screen.getByText('115 MB')).toBeVisible();
    expect(screen.getByText('32.0 MB', { selector: 'span.text-3xl' })).toBeVisible();
    expect(screen.getByText('Old Installer')).toBeVisible();

    // Expand multi-file bundle and delete one individual file (scope=file)
    await user.click(screen.getByRole('button', { name: 'Files' }));
    await user.click(await screen.findByRole('button', { name: 'Delete file release-notes.pdf' }));
    const fileDialog = await screen.findByRole('dialog', { name: 'Delete this file permanently?' });
    await user.click(within(fileDialog).getByRole('button', { name: 'Delete and free 2.0 MB' }));
    expect(calls[0]).toEqual({
      method: 'DELETE',
      url: '/api/admin/documents/d-notes?scope=file',
    });

    // Reclaim expired/revoked space in one click
    await user.click(screen.getByRole('button', { name: 'Reclaim 32.0 MB' }));
    const reclaimDialog = await screen.findByRole('dialog', {
      name: 'Reclaim expired and revoked storage?',
    });
    await user.click(within(reclaimDialog).getByRole('button', { name: 'Reclaim 32.0 MB' }));
    expect(calls[1]).toEqual({
      method: 'POST',
      url: '/api/admin/documents/purge',
      body: { mode: 'reclaimable' },
    });
  });

  it('supports bulk selection and deletion of checked documents', async () => {
    let purgeBody: unknown = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/admin/users')) return json({ items: [] });
        if (init?.method === 'POST' && url.endsWith('/api/admin/documents/purge')) {
          purgeBody = JSON.parse(String(init.body));
          return json({
            deletedShares: 2,
            deletedFiles: 3,
            freedBytes: 120_586_240,
            deletedIds: ['d-bundle', 'd-notes', 'd-old'],
          });
        }
        return json(payload);
      }),
    );

    const user = userEvent.setup();
    renderRoutes(
      [{ path: '/admin/documents', element: <AdminDocumentsPage /> }],
      ['/admin/documents'],
    );

    await user.click(await screen.findByRole('checkbox', { name: 'Select Old Installer' }));
    await user.click(screen.getByRole('button', { name: 'Delete selected (32.0 MB)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete 1 selected document?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete and free 32.0 MB' }));
    expect(purgeBody).toEqual({ mode: 'selected', ids: ['d-old'] });
  });
});
