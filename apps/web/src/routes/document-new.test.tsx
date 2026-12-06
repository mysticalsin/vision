import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DOWNLOAD_ONLY, OPENS_IN_BROWSER } from '@/lib/document-file';
import { renderRoutes } from '../../test/helpers';
import NewDocumentPage from './document-new';

describe('new document file picker', () => {
  it('offers any file and keeps the email and public gates', () => {
    renderRoutes([{ path: '/documents/new', element: <NewDocumentPage /> }], ['/documents/new']);
    const input = screen.getByLabelText('File');
    expect(input).toHaveAttribute('type', 'file');
    expect(input.getAttribute('accept')).toBeNull();
    expect(screen.getByText('Any file, up to 3 GB.')).toBeVisible();
    expect(screen.queryByText(/PowerPoint|Word, Excel|office file/i)).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Email required/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Fully public/ })).toBeInTheDocument();
  });

  it('shows size and download-only handling for a disk image, and a browser preview for a small PDF', async () => {
    const user = userEvent.setup();
    renderRoutes([{ path: '/documents/new', element: <NewDocumentPage /> }], ['/documents/new']);
    const input = screen.getByLabelText('File');
    await user.upload(
      input,
      new File([Uint8Array.of(1, 2, 3, 4)], 'Vision.dmg', { type: 'application/octet-stream' }),
    );
    const dmg = screen.getByRole('region', { name: 'File' });
    expect(within(dmg).getByRole('heading', { name: 'Vision.dmg' })).toBeVisible();
    expect(within(dmg).getByText('DMG · 4 B')).toBeVisible();
    expect(within(dmg).getByText(DOWNLOAD_ONLY)).toBeVisible();
    expect(dmg).not.toHaveTextContent(/virus|scanned|malware/i);

    await user.upload(
      input,
      new File([Uint8Array.of(0x25, 0x50, 0x44, 0x46)], 'brief.pdf', { type: 'text/html' }),
    );
    const pdf = screen.getByRole('region', { name: 'File' });
    expect(within(pdf).getByText('PDF · 4 B')).toBeVisible();
    expect(within(pdf).getByText(OPENS_IN_BROWSER)).toBeVisible();
    expect(within(pdf).queryByText(DOWNLOAD_ONLY)).not.toBeInTheDocument();
  });
});
