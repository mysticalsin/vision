import { describe, expect, it } from 'vitest';
import { UPLOAD_PART_SIZE } from './schemas/upload.js';
import {
  MAX_DOCUMENT_BYTES,
  contentDisposition,
  documentDisposition,
  documentObjectKey,
  documentPartCount,
  documentPartLength,
  parseByteRange,
  resolveDocumentType,
} from './documents.js';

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
    });
    expect(resolveDocumentType('model.xlsx', 'application/octet-stream')?.extension).toBe('xlsx');
    expect(resolveDocumentType('pack.zip', 'application/x-zip-compressed')?.extension).toBe('zip');
  });

  it('refuses executables, html, and a type that does not belong to the extension', () => {
    for (const name of ['run.exe', 'page.html', 'slide.svg', 'script.js', 'no-extension', '.pdf']) {
      expect(resolveDocumentType(name, 'application/octet-stream'), name).toBeNull();
    }
    expect(resolveDocumentType('deck.pdf', 'text/html')).toBeNull();
    expect(resolveDocumentType('folder/deck.pdf.exe', 'application/pdf')).toBeNull();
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

  it('treats an empty object and a zero suffix as unsatisfiable', () => {
    expect(parseByteRange('', 100)).toEqual({ kind: 'full' });
    expect(parseByteRange('  ', 100)).toEqual({ kind: 'full' });
    expect(parseByteRange('bytes=0-0', 0).kind).toBe('unsatisfiable');
    expect(parseByteRange('bytes=-1', 0).kind).toBe('unsatisfiable');
    expect(parseByteRange('bytes=-0', 100).kind).toBe('unsatisfiable');
    expect(parseByteRange('bytes=', 100).kind).toBe('unsatisfiable');
    expect(parseByteRange('bytes=0-9;foo=bar', 100).kind).toBe('unsatisfiable');
  });
});
