import { describe, expect, it } from 'vitest';
import { CreateDocumentBody } from './schemas/document.js';
import { UPLOAD_PART_SIZE } from './schemas/upload.js';
import {
  DOCUMENT_FALLBACK_TYPE,
  MAX_DOCUMENT_BYTES,
  PDF_PREVIEW_MAX_BYTES,
  contentDisposition,
  documentCanPreview,
  documentDisposition,
  documentObjectKey,
  documentPartCount,
  documentPartLength,
  parseByteRange,
  resolveDocumentType,
} from './documents.js';

const uploadBody = (over: Record<string, unknown> = {}) => ({
  filename: 'brief.pdf',
  size: 4,
  contentType: 'application/pdf',
  access: 'email',
  expiry: { kind: 'days', days: 7 },
  ...over,
});

describe('resolveDocumentType', () => {
  it('accepts office files, PDF, and other documents from the extension', () => {
    expect(resolveDocumentType('Q3 Deck.PPTX', '')).toEqual({
      extension: 'pptx',
      contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
    expect(resolveDocumentType('notes.docx', 'application/octet-stream')).toEqual({
      extension: 'docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    expect(resolveDocumentType('board.pdf', 'application/pdf; charset=binary')).toMatchObject({
      extension: 'pdf',
      contentType: 'application/pdf',
    });
    expect(resolveDocumentType('model.xlsx', 'application/octet-stream').extension).toBe('xlsx');
    expect(resolveDocumentType('pack.zip', 'application/x-zip-compressed')).toEqual({
      extension: 'zip',
      contentType: 'application/zip',
    });
  });

  it('accepts disk images, executables, and arbitrary binaries the old list refused', () => {
    expect(resolveDocumentType('Vision.dmg', 'application/octet-stream')).toEqual({
      extension: 'dmg',
      contentType: DOCUMENT_FALLBACK_TYPE,
    });
    expect(resolveDocumentType('setup.exe', 'application/x-msdownload')).toEqual({
      extension: 'exe',
      contentType: DOCUMENT_FALLBACK_TYPE,
    });
    expect(resolveDocumentType('firmware.bin', '')).toEqual({
      extension: 'bin',
      contentType: DOCUMENT_FALLBACK_TYPE,
    });
    expect(resolveDocumentType('payload', 'application/octet-stream')).toEqual({
      extension: '',
      contentType: DOCUMENT_FALLBACK_TYPE,
    });
    expect(resolveDocumentType('archive.7z', 'application/x-7z-compressed').contentType).toBe(
      DOCUMENT_FALLBACK_TYPE,
    );
  });

  it('serves the extension type and never the browser declaration', () => {
    expect(resolveDocumentType('deck.pdf', 'text/html')).toEqual({
      extension: 'pdf',
      contentType: 'application/pdf',
    });
    expect(resolveDocumentType('folder/deck.pdf.exe', 'application/pdf')).toEqual({
      extension: 'exe',
      contentType: DOCUMENT_FALLBACK_TYPE,
    });
    expect(resolveDocumentType('page.html', 'text/html').contentType).toBe(DOCUMENT_FALLBACK_TYPE);
    expect(resolveDocumentType('slide.svg', 'image/svg+xml').contentType).toBe(
      DOCUMENT_FALLBACK_TYPE,
    );
    expect(resolveDocumentType('script.js', 'text/javascript').contentType).toBe(
      DOCUMENT_FALLBACK_TYPE,
    );
    expect(resolveDocumentType('.pdf', 'application/pdf').contentType).toBe(DOCUMENT_FALLBACK_TYPE);
  });
});

describe('create document body', () => {
  it('parses a disk image and an executable, and still refuses size and access outside the gates', () => {
    expect(CreateDocumentBody.safeParse(uploadBody({ filename: 'Vision.dmg' })).success).toBe(true);
    expect(
      CreateDocumentBody.safeParse(
        uploadBody({ filename: 'setup.exe', contentType: 'application/octet-stream' }),
      ).success,
    ).toBe(true);
    expect(
      CreateDocumentBody.safeParse(uploadBody({ filename: 'page.html', contentType: 'text/html' }))
        .success,
    ).toBe(true);
    expect(CreateDocumentBody.safeParse(uploadBody({ size: MAX_DOCUMENT_BYTES })).success).toBe(
      true,
    );
    expect(CreateDocumentBody.safeParse(uploadBody({ size: MAX_DOCUMENT_BYTES + 1 })).success).toBe(
      false,
    );
    expect(CreateDocumentBody.safeParse(uploadBody({ access: 'link' })).success).toBe(false);
    expect(CreateDocumentBody.safeParse(uploadBody({ access: 'public' })).success).toBe(true);
  });
});

describe('document parts', () => {
  it('splits 3 GiB into 384 parts of 8 MiB and keeps a short last part', () => {
    expect(MAX_DOCUMENT_BYTES).toBe(3 * 1024 ** 3);
    expect(documentPartCount(MAX_DOCUMENT_BYTES)).toBe(384);
    expect(documentPartLength(MAX_DOCUMENT_BYTES, 1)).toBe(UPLOAD_PART_SIZE);
    expect(documentPartLength(MAX_DOCUMENT_BYTES, 384)).toBe(UPLOAD_PART_SIZE);
    expect(documentPartCount(UPLOAD_PART_SIZE + 1)).toBe(2);
    expect(documentPartLength(UPLOAD_PART_SIZE + 1, 1)).toBe(UPLOAD_PART_SIZE);
    expect(documentPartLength(UPLOAD_PART_SIZE + 1, 2)).toBe(1);
  });
});

describe('documentCanPreview', () => {
  it('allows a PDF at the 32 MiB cap and nothing else', () => {
    expect(documentCanPreview('application/pdf', PDF_PREVIEW_MAX_BYTES)).toBe(true);
    expect(documentCanPreview('application/pdf', PDF_PREVIEW_MAX_BYTES + 1)).toBe(false);
    expect(documentCanPreview('application/octet-stream', 4)).toBe(false);
    expect(
      documentCanPreview(
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        1200,
      ),
    ).toBe(false);
  });
});

describe('download headers', () => {
  it('serves PDF inline only when asked, and keeps other types as downloads', () => {
    expect(documentDisposition('application/pdf', true)).toBe('inline');
    expect(documentDisposition('application/pdf', false)).toBe('attachment');
    expect(
      documentDisposition(
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        true,
      ),
    ).toBe('attachment');
    expect(documentDisposition('application/octet-stream', true)).toBe('attachment');
  });

  it('builds a header from the safe filename', () => {
    expect(contentDisposition('Q3 deck.pdf', 'attachment')).toBe(
      'attachment; filename="Q3-deck.pdf"; filename*=UTF-8\'\'Q3-deck.pdf',
    );
    expect(documentObjectKey('doc1', 'Q3 deck.pdf')).toBe('documents/doc1/original/Q3-deck.pdf');
  });
});

describe('parseByteRange', () => {
  it('reads a single range and refuses the rest', () => {
    expect(parseByteRange(undefined, 100)).toEqual({ kind: 'full' });
    expect(parseByteRange('bytes=0-9', 100)).toEqual({
      kind: 'partial',
      range: { offset: 0, length: 10 },
      offset: 0,
      length: 10,
    });
    expect(parseByteRange('bytes=90-', 100)).toMatchObject({ offset: 90, length: 10 });
    expect(parseByteRange('bytes=-20', 100)).toMatchObject({
      range: { suffix: 20 },
      offset: 80,
      length: 20,
    });
    expect(parseByteRange('bytes=100-120', 100).kind).toBe('unsatisfiable');
    expect(parseByteRange('bytes=0-1,2-3', 100).kind).toBe('unsatisfiable');
    expect(parseByteRange('bytes=5-1', 100).kind).toBe('unsatisfiable');
  });
});
