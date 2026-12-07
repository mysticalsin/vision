import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { json, renderRoutes } from '../../test/helpers';
import FileSharePage from './file-share';
import NewDocumentPage from './document-new';

function publicDoc(over: Record<string, unknown> = {}) {
  return {
    state: 'open',
    access: 'public',
    title: 'Vision Desktop Installer',
    filename: 'Vision-2.0.dmg',
    contentType: 'application/x-apple-diskimage',
    size: 84_934_656,
    message: 'macOS Apple Silicon build.',
    expiresAt: null,
    sender: { name: 'Ada Lovelace', email: 'ada@mantu.com' },
    viewerEmail: null,
    preview: false,
    previewKind: 'none',
    fileType: { extension: 'dmg', label: 'macOS Disk Image', category: 'installer' },
    safety: {
      level: 'executable',
      label: 'Executable file',
      detail: 'macOS Disk Image — download only; run only if you trust the sender.',
      verified: true,
      mismatch: false,
    },
    ...over,
  };
}

describe('FileSharePage preview, size, and safety', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders clean size, format, executable warning, and download-only action for a .dmg', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(publicDoc())),
    );
    renderRoutes([{ path: '/files/:token', element: <FileSharePage /> }], ['/files/tok-dmg']);
    expect(await screen.findByText('Vision Desktop Installer')).toBeVisible();
    expect(screen.getByText('Vision-2.0.dmg')).toBeVisible();
    expect(screen.getByText('macOS Disk Image')).toBeVisible();
    expect(screen.getByText('81.0 MB')).toBeVisible();
    expect(screen.getByText('Executable file')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      '/api/public/files/tok-dmg/file',
    );
    expect(screen.queryByRole('link', { name: 'Preview PDF' })).toBeNull();
  });

  it('renders verified format badge and Preview PDF link for a verified PDF', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          publicDoc({
            title: 'Board Memo',
            filename: 'board-memo.pdf',
            contentType: 'application/pdf',
            size: 2_097_152,
            preview: true,
            previewKind: 'pdf',
            fileType: { extension: 'pdf', label: 'PDF Document', category: 'document' },
            safety: {
              level: 'safe',
              label: 'Verified format',
              detail: 'Format verified — non-executable file.',
              verified: true,
              mismatch: false,
            },
          }),
        ),
      ),
    );
    renderRoutes([{ path: '/files/:token', element: <FileSharePage /> }], ['/files/tok-pdf']);
    expect(await screen.findByText('Board Memo')).toBeVisible();
    expect(screen.getByText('2.0 MB')).toBeVisible();
    expect(screen.getByText('Verified format')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Preview PDF' })).toHaveAttribute(
      'href',
      '/api/public/files/tok-pdf/file?disposition=inline',
    );
  });

  it('renders an inline image preview for a verified PNG and suppresses preview on spoofed mismatch', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('tok-spoof')) {
          return json(
            publicDoc({
              title: 'Suspicious PDF',
              filename: 'invoice.pdf',
              contentType: 'application/pdf',
              size: 4096,
              preview: false,
              previewKind: 'none',
              fileType: { extension: 'pdf', label: 'PDF Document', category: 'document' },
              safety: {
                level: 'executable',
                label: 'File type mismatch',
                detail:
                  'Contents look like a Windows executable, not .pdf. Only open if you trust the sender.',
                verified: true,
                mismatch: true,
              },
            }),
          );
        }
        return json(
          publicDoc({
            title: 'Architecture Diagram',
            filename: 'arch.png',
            contentType: 'image/png',
            size: 1536,
            preview: true,
            previewKind: 'image',
            fileType: { extension: 'png', label: 'PNG Image', category: 'image' },
            safety: {
              level: 'safe',
              label: 'Verified format',
              detail: 'Format verified — non-executable file.',
              verified: true,
              mismatch: false,
            },
          }),
        );
      }),
    );

    renderRoutes([{ path: '/files/:token', element: <FileSharePage /> }], ['/files/tok-png']);
    const img = await screen.findByRole('img', { name: 'arch.png' });
    expect(img).toHaveAttribute('src', '/api/public/files/tok-png/file?disposition=inline');
    expect(screen.getByText('1.5 KB')).toBeVisible();
    expect(screen.getByText('Verified format')).toBeVisible();

    renderRoutes([{ path: '/files/:token', element: <FileSharePage /> }], ['/files/tok-spoof']);
    expect(await screen.findByText('File type mismatch')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Preview PDF' })).toBeNull();
  });

  it('renders multi-file bundles with total size, aggregate safety, Download all, and per-file links', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          publicDoc({
            title: 'Release Kit v2.0',
            fileCount: 2,
            totalSize: 87_031_808,
            safety: {
              level: 'executable',
              label: 'Includes executable',
              detail:
                '1 of 2 files is an executable or installer — run only if you trust the sender.',
              verified: true,
              mismatch: false,
            },
            files: [
              {
                id: 'f-dmg',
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
                  verified: true,
                  mismatch: false,
                },
              },
              {
                id: 'f-pdf',
                filename: 'release-notes.pdf',
                contentType: 'application/pdf',
                size: 2_097_152,
                preview: true,
                previewKind: 'pdf',
                fileType: { extension: 'pdf', label: 'PDF Document', category: 'document' },
                safety: {
                  level: 'safe',
                  label: 'Verified format',
                  detail: 'Format verified — non-executable file.',
                  verified: true,
                  mismatch: false,
                },
              },
            ],
          }),
        ),
      ),
    );

    renderRoutes([{ path: '/files/:token', element: <FileSharePage /> }], ['/files/tok-bundle']);
    expect(await screen.findByText('Release Kit v2.0')).toBeVisible();
    expect(screen.getByText('Public files')).toBeVisible();
    expect(screen.getByText('2 files')).toBeVisible();
    expect(screen.getByText('83.0 MB')).toBeVisible();
    expect(screen.getByText('Includes executable')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Download all (2)' })).toBeVisible();

    const downloads = screen.getAllByRole('link', { name: 'Download' });
    expect(downloads).toHaveLength(2);
    expect(downloads[0]).toHaveAttribute('href', '/api/public/files/tok-bundle/files/f-dmg');
    expect(downloads[1]).toHaveAttribute('href', '/api/public/files/tok-bundle/files/f-pdf');
    expect(screen.getByRole('link', { name: 'Preview PDF' })).toHaveAttribute(
      'href',
      '/api/public/files/tok-bundle/files/f-pdf?disposition=inline',
    );
  });
});

describe('NewDocumentPage universal multi-file selection & local inspection', () => {
  it('accepts multiple files of any type, computes aggregate safety, and lets users remove files', async () => {
    renderRoutes([{ path: '/documents/new', element: <NewDocumentPage /> }], ['/documents/new']);
    const input = screen.getByLabelText('Document') as HTMLInputElement;
    expect(input.hasAttribute('accept')).toBe(false);
    expect(input.multiple).toBe(true);

    const exe = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0x00])], 'Setup.exe', {
      type: 'application/x-msdownload',
    });
    const pdf = new File([new TextEncoder().encode('%PDF-1.7\nhello')], 'guide.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(input, { target: { files: [exe, pdf] } });

    expect(await screen.findByText('Setup.exe')).toBeVisible();
    expect(screen.getByText('guide.pdf')).toBeVisible();
    expect(screen.getByText('Files (2)')).toBeVisible();
    expect(screen.getByText('Includes executable')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Upload 2 files and create link' })).toBeEnabled();

    // Remove the .exe and add a spoofed PDF to verify live local 64-byte inspection
    fireEvent.click(screen.getByRole('button', { name: 'Remove Setup.exe' }));
    expect(screen.queryByText('Setup.exe')).toBeNull();
    expect(screen.getByRole('button', { name: 'Upload and create link' })).toBeEnabled();

    const spoofed = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0x00])], 'invoice.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(input, { target: { files: [spoofed] } });
    await waitFor(() => {
      expect(screen.getAllByText('File type mismatch')).toHaveLength(2);
    });
  });
});
