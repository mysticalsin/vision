import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  detectFileType,
  documentDownloadDecision,
  documentFilename,
  documentUploadAllowed,
  documentViewDecision,
  DOCUMENT_MAX_BYTES,
} from './files.js';
import { previewOffice } from './office-preview.js';
import { hashPassword, verifyPassword } from './password.js';
import { signDocumentGrant, verifyDocumentGrant } from './grant.js';

describe('document files', () => {
  it('accepts a matching extension and type, and refuses a mismatch', () => {
    expect(detectFileType('brief.pdf', 'application/pdf')).toBe('pdf');
    expect(detectFileType('deck.pptx', 'application/octet-stream')).toBe('pptx');
    expect(
      detectFileType(
        'notes.pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    ).toBeNull();
  });

  it('keeps a plain filename and drops a path', () => {
    expect(documentFilename('folder/Q3 Report.pdf')).toBe('Q3 Report.pdf');
    expect(documentFilename('..')).toBeNull();
    expect(documentUploadAllowed(1)).toBe(true);
    expect(documentUploadAllowed(DOCUMENT_MAX_BYTES + 1)).toBe(false);
  });

  it('refuses a download when it is off, and never returns the original when a watermark is on', () => {
    expect(
      documentDownloadDecision({
        downloadAllowed: false,
        watermarkEnabled: true,
        fileType: 'pdf',
        byteSize: 10,
      }),
    ).toBe('deny');
    expect(documentViewDecision({ watermarkEnabled: true, fileType: 'pdf', byteSize: 10 })).toBe(
      'stamp',
    );
    expect(documentViewDecision({ watermarkEnabled: false, fileType: 'docx', byteSize: 10 })).toBe(
      'preview',
    );
  });
});

describe('office preview', () => {
  it('reads a heading out of a docx package', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Northwind</w:t></w:r></w:p></w:body></w:document>`;
    const bytes = zipSync({ 'word/document.xml': strToU8(xml) });
    const preview = previewOffice(bytes, 'docx');
    expect(preview?.kind).toBe('docx');
    if (preview?.kind !== 'docx') return;
    expect(
      preview.blocks.some((block) => block.kind === 'heading' && block.text === 'Northwind'),
    ).toBe(true);
  });
});

describe('document password and grant', () => {
  it('round-trips a password and a grant, and rejects a playback-shaped token', async () => {
    const stored = await hashPassword('correct-horse');
    expect(await verifyPassword('correct-horse', stored)).toBe(true);
    expect(await verifyPassword('wrong-horse', stored)).toBe(false);
    const claims = {
      kind: 'document' as const,
      sub: 'viewer:01ARZ3NDEKTSV4RRFFQ69G5FAV',
      shareId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      documentId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      versionId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      email: 'ada@example.com',
      exp: 5_000,
      watermark: true,
      download: false,
    };
    const token = await signDocumentGrant(claims, 'secret-secret-secret-secret');
    expect(await verifyDocumentGrant(token, 'secret-secret-secret-secret', 4_000)).toEqual(claims);
    expect(await verifyDocumentGrant(token, 'secret-secret-secret-secret', 5_000)).toBeNull();
    expect(
      await verifyDocumentGrant('not-a-grant', 'secret-secret-secret-secret', 4_000),
    ).toBeNull();
  });
});
