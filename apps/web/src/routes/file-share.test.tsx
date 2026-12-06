import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DOWNLOAD_ONLY, OPENS_IN_BROWSER } from '@/lib/document-file';
import type { PublicDocument } from '@/lib/documents';
import { json, renderRoutes } from '../../test/helpers';
import FileSharePage from './file-share';

function publicDoc(over: Partial<PublicDocument> = {}): PublicDocument {
  return {
    state: 'open',
    access: 'public',
    title: 'Installer',
    filename: 'Vision.dmg',
    contentType: 'application/octet-stream',
    size: Math.round(1.2 * 1024 ** 3),
    message: null,
    expiresAt: null,
    sender: { name: 'Ada', email: 'ada@mantu.com' },
    viewerEmail: null,
    preview: false,
    ...over,
  };
}

function renderFile(doc: PublicDocument) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => json(doc)),
  );
  renderRoutes([{ path: '/files/:token', element: <FileSharePage /> }], ['/files/tok']);
}

describe('file share preview', () => {
  it('shows a disk image as a download with its size and no preview', async () => {
    renderFile(publicDoc());
    const file = await screen.findByRole('region', { name: 'File' });
    expect(within(file).getByRole('heading', { name: 'Vision.dmg' })).toBeVisible();
    expect(within(file).getByText('DMG · 1.2 GB')).toBeVisible();
    expect(within(file).getByText(DOWNLOAD_ONLY)).toBeVisible();
    expect(within(file).queryByRole('link', { name: 'Preview' })).not.toBeInTheDocument();
    expect(within(file).getByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      '/api/public/files/tok/file',
    );
    expect(screen.queryByText(/Public file|virus|scanned|malware/i)).not.toBeInTheDocument();
  });

  it('offers a browser preview for a PDF at 12.4 MB', async () => {
    renderFile(
      publicDoc({
        title: 'brief.pdf',
        filename: 'brief.pdf',
        contentType: 'application/pdf',
        size: Math.round(12.4 * 1024 ** 2),
        preview: true,
      }),
    );
    const file = await screen.findByRole('region', { name: 'File' });
    expect(within(file).getByRole('heading', { name: 'brief.pdf' })).toBeVisible();
    expect(within(file).getByText('PDF · 12.4 MB')).toBeVisible();
    expect(within(file).getByText(OPENS_IN_BROWSER)).toBeVisible();
    expect(within(file).getByRole('link', { name: 'Preview' })).toHaveAttribute(
      'href',
      '/api/public/files/tok/file?disposition=inline',
    );
    expect(within(file).getByRole('link', { name: 'Download' })).toBeVisible();
  });

  it('does not preview an executable even when the payload says it is a PDF', async () => {
    renderFile(
      publicDoc({
        title: 'setup.exe',
        filename: 'setup.exe',
        contentType: 'application/octet-stream',
        size: 2,
        preview: true,
      }),
    );
    const file = await screen.findByRole('region', { name: 'File' });
    expect(within(file).getByText('EXE · 2 B')).toBeVisible();
    expect(within(file).getByText(DOWNLOAD_ONLY)).toBeVisible();
    expect(within(file).queryByRole('link', { name: 'Preview' })).not.toBeInTheDocument();
  });
});
