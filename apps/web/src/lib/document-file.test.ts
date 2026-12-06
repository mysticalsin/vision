import { PDF_PREVIEW_MAX_BYTES } from '@vision/core';
import { describe, expect, it } from 'vitest';
import {
  DOWNLOAD_ONLY,
  DOWNLOAD_ONLY_LARGE,
  OPENS_IN_BROWSER,
  documentFileFacts,
  localDocumentFileFacts,
} from './document-file';

describe('documentFileFacts', () => {
  it('shows a previewable PDF with its size next to the type', () => {
    const facts = documentFileFacts({
      filename: 'brief.pdf',
      contentType: 'application/pdf',
      size: Math.round(12.4 * 1024 ** 2),
    });
    expect(facts.typeLabel).toBe('PDF');
    expect(facts.sizeLabel).toBe('12.4 MB');
    expect(facts.preview).toBe(true);
    expect(facts.handling).toBe(OPENS_IN_BROWSER);
    expect(facts.handling).not.toMatch(/virus|scanned|malware/i);
  });

  it('keeps a PDF over 32 MiB as a download', () => {
    const facts = documentFileFacts({
      filename: 'brief.pdf',
      contentType: 'application/pdf',
      size: PDF_PREVIEW_MAX_BYTES + 1,
    });
    expect(facts.preview).toBe(false);
    expect(facts.handling).toBe(DOWNLOAD_ONLY_LARGE);
  });

  it('treats a disk image, an executable, and an unnamed binary as download only', () => {
    const dmg = localDocumentFileFacts({
      name: 'Vision.dmg',
      size: Math.round(1.2 * 1024 ** 3),
      type: 'application/octet-stream',
    });
    expect(dmg.typeLabel).toBe('DMG');
    expect(dmg.sizeLabel).toBe('1.2 GB');
    expect(dmg.preview).toBe(false);
    expect(dmg.handling).toBe(DOWNLOAD_ONLY);

    const exe = localDocumentFileFacts({
      name: 'setup.exe',
      size: 2,
      type: 'application/x-msdownload',
    });
    expect(exe.typeLabel).toBe('EXE');
    expect(exe.handling).toBe(DOWNLOAD_ONLY);
    expect(exe.preview).toBe(false);

    const bare = localDocumentFileFacts({
      name: 'firmware',
      size: 8,
      type: 'application/octet-stream',
    });
    expect(bare.typeLabel).toBe('File');
    expect(bare.handling).toBe(DOWNLOAD_ONLY);
  });

  it('does not preview HTML or a deck even when the browser calls it a PDF', () => {
    const html = localDocumentFileFacts({
      name: 'page.html',
      size: 32,
      type: 'text/html',
    });
    expect(html.typeLabel).toBe('HTML');
    expect(html.preview).toBe(false);
    expect(html.handling).toBe(DOWNLOAD_ONLY);

    const deck = localDocumentFileFacts({
      name: 'q3.pptx',
      size: 1200,
      type: 'application/pdf',
    });
    expect(deck.typeLabel).toBe('PPTX');
    expect(deck.sizeLabel).toBe('1.2 KB');
    expect(deck.preview).toBe(false);
    expect(deck.handling).toBe(DOWNLOAD_ONLY);
  });
});
