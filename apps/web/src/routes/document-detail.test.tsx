import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DOWNLOAD_ONLY, OPENS_IN_BROWSER } from '@/lib/document-file';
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
    const file = screen.getByRole('region', { name: 'File' });
    expect(within(file).getByRole('heading', { name: 'q3.pptx' })).toBeVisible();
    expect(within(file).getByText('PPTX · 1.2 KB')).toBeVisible();
    expect(within(file).getByText(DOWNLOAD_ONLY)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Make fully public' }));
    const dialog = await screen.findByRole('dialog', { name: 'Make this document fully public?' });
    await user.click(within(dialog).getByRole('button', { name: 'Make fully public' }));
    expect(await screen.findByText('Fully public. No email.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Require email' }));
    const back = await screen.findByRole('dialog', { name: 'Require an email again?' });
    await user.click(within(back).getByRole('button', { name: 'Require email' }));
    expect(await screen.findByText('Email required.')).toBeVisible();
  });

  it('shows a small PDF as a browser preview with its size', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          ...detail,
          title: 'Brief',
          filename: 'brief.pdf',
          contentType: 'application/pdf',
          size: Math.round(12.4 * 1024 ** 2),
          preview: true,
        }),
      ),
    );
    renderRoutes([{ path: '/documents/:id', element: <DocumentDetailPage /> }], ['/documents/d1']);
    const file = await screen.findByRole('region', { name: 'File' });
    expect(within(file).getByText('PDF · 12.4 MB')).toBeVisible();
    expect(within(file).getByText(OPENS_IN_BROWSER)).toBeVisible();
    expect(file).not.toHaveTextContent(/virus|scanned|malware/i);
  });
});
