import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearToasts } from '@/components/ui/toast';
import { json, renderRoutes } from '../../test/helpers';
import DocumentDetailPage from './document-detail';

const detail = {
  id: 'd1',
  title: 'Q3 deck',
  filename: 'q3.pptx',
  contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  size: 1200,
  status: 'ready',
  createdAt: Date.UTC(2026, 10, 3),
  message: null,
  preview: false,
  share: {
    id: 's1',
    url: 'https://vision.example/files/token',
    accessMode: 'email' as 'email' | 'public',
    expiresAt: null,
    revokedAt: null,
    status: 'active' as const,
  },
  viewers: [],
};

describe('document access toggle', () => {
  beforeEach(() => {
    clearToasts();
    vi.unstubAllGlobals();
  });

  it('switches a document from email to public and back', async () => {
    let mode: 'email' | 'public' = 'email';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/me')) {
          return json({
            user: {
              id: 'u1',
              email: 'member@mantu.com',
              name: 'Member',
              role: 'member',
              sections: ['videos', 'shares'],
            },
          });
        }
        if (url.endsWith('/api/documents/d1') && init?.method === 'PATCH') {
          mode = (JSON.parse(String(init.body)) as { access: 'email' | 'public' }).access;
          return json({ id: 's1', accessMode: mode });
        }
        return json({
          ...detail,
          share: { ...detail.share, accessMode: mode },
        });
      }),
    );
    const user = userEvent.setup();
    renderRoutes([{ path: '/documents/:id', element: <DocumentDetailPage /> }], ['/documents/d1']);
    expect(await screen.findByText('Email required.')).toBeVisible();
    expect(screen.getByText('PowerPoint Presentation')).toBeVisible();
    expect(screen.getByText('1.2 KB')).toBeVisible();
    expect(screen.getByText('Standard file')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      '/api/documents/d1/file',
    );
    // Members cannot permanently delete documents
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Make fully public' }));
    const dialog = await screen.findByRole('dialog', { name: 'Make this document fully public?' });
    await user.click(within(dialog).getByRole('button', { name: 'Make fully public' }));
    expect(await screen.findByText('Fully public. No email.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Require email' }));
    const back = await screen.findByRole('dialog', { name: 'Require an email again?' });
    await user.click(within(back).getByRole('button', { name: 'Require email' }));
    expect(await screen.findByText('Email required.')).toBeVisible();
  });

  it('shows permanent Delete to admins and calls DELETE /api/admin/documents/:id', async () => {
    let deletedUrl = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/me')) {
          return json({
            user: {
              id: 'u-admin',
              email: 'admin@mantu.com',
              name: 'Admin',
              role: 'admin',
              sections: ['videos', 'shares', 'platform.admin'],
            },
          });
        }
        if (url.endsWith('/api/admin/documents/d1') && init?.method === 'DELETE') {
          deletedUrl = url;
          return json({
            deletedIds: ['d1'],
            deletedFiles: 1,
            freedBytes: 1200,
            shareDeleted: true,
          });
        }
        return json(detail);
      }),
    );
    const user = userEvent.setup();
    renderRoutes(
      [
        { path: '/documents/:id', element: <DocumentDetailPage /> },
        { path: '/admin/documents', element: <h1>Admin storage</h1> },
      ],
      ['/documents/d1'],
    );
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete document permanently?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete and free 1.2 KB' }));
    expect(await screen.findByText('Admin storage')).toBeVisible();
    expect(deletedUrl).toContain('/api/admin/documents/d1');
  });
});
