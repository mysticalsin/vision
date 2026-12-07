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
        if (String(input).endsWith('/api/documents/d1') && init?.method === 'PATCH') {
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
    await user.click(screen.getByRole('button', { name: 'Make fully public' }));
    const dialog = await screen.findByRole('dialog', { name: 'Make this document fully public?' });
    await user.click(within(dialog).getByRole('button', { name: 'Make fully public' }));
    expect(await screen.findByText('Fully public. No email.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Require email' }));
    const back = await screen.findByRole('dialog', { name: 'Require an email again?' });
    await user.click(within(back).getByRole('button', { name: 'Require email' }));
    expect(await screen.findByText('Email required.')).toBeVisible();
  });
});
