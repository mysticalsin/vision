import { describe, expect, it } from 'vitest';
import { UPLOAD_PART_SIZE } from './schemas/upload.js';
import {
  IMAGE_PREVIEW_MAX_BYTES,
  MAX_DOCUMENT_BUNDLE_FILES,
  MAX_DOCUMENT_BYTES,
  PDF_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  assessDocumentSafety,
  contentDisposition,
  defaultBundleTitle,
  describeDocumentFile,
  detectDoubleExtension,
  detectMagicSignature,
  documentDisposition,
  documentObjectKey,
  documentPartCount,
  documentPartLength,
  documentPreviewKind,
  parseByteRange,
  resolveDocumentType,
  summarizeBundleSafety,
} from './documents.js';

const ascii = (s: string) => new TextEncoder().encode(s);

describe('resolveDocumentType', () => {
  it('accepts office files, PDF, installers, archives, web files, and arbitrary binaries safely', () => {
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
    expect(resolveDocumentType('Vision-2.1.dmg', '')).toEqual({
      extension: 'dmg',
      contentType: 'application/x-apple-diskimage',
    });
    expect(resolveDocumentType('Setup.exe', 'application/x-msdownload')).toEqual({
      extension: 'exe',
      contentType: 'application/octet-stream',
    });
    expect(resolveDocumentType('Installer.pkg', '')).toEqual({
      extension: 'pkg',
      contentType: 'application/octet-stream',
    });
    expect(resolveDocumentType('archive.7z', '')).toEqual({
      extension: '7z',
      contentType: 'application/x-7z-compressed',
    });
    // Active web types are accepted for sharing, NEVER stored with executable browser MIME types
    expect(resolveDocumentType('page.html', 'text/html')).toEqual({
      extension: 'html',
      contentType: 'application/octet-stream',
    });
    expect(resolveDocumentType('logo.svg', 'image/svg+xml')).toEqual({
      extension: 'svg',
      contentType: 'application/octet-stream',
    });
    expect(resolveDocumentType('script.js', 'application/javascript')).toEqual({
      extension: 'js',
      contentType: 'application/octet-stream',
    });
    // Extensionless and custom binary files are accepted as octet-stream
    expect(resolveDocumentType('README', '')).toEqual({
      extension: '',
      contentType: 'application/octet-stream',
    });
    expect(resolveDocumentType('design.fig', '')).toEqual({
      extension: 'fig',
      contentType: 'application/octet-stream',
    });
  });

  it('refuses empty/dot filenames and active-web MIME spoofing on non-web extensions', () => {
    for (const bad of ['', '   ', '.', '..', '/']) {
      expect(resolveDocumentType(bad, 'application/octet-stream'), bad).toBeNull();
    }
    expect(resolveDocumentType('deck.pdf', 'text/html')).toBeNull();
    expect(resolveDocumentType('photo.png', 'image/svg+xml')).toBeNull();
    expect(resolveDocumentType('notes.txt', 'text/javascript')).toBeNull();
  });
});

describe('describeDocumentFile', () => {
  it('classifies installers, archives, documents, images, and unknown files cleanly', () => {
    expect(describeDocumentFile('Vision.dmg', 'application/x-apple-diskimage')).toEqual({
      extension: 'dmg',
      label: 'macOS Disk Image',
      category: 'installer',
    });
    expect(describeDocumentFile('Setup.exe', 'application/octet-stream')).toEqual({
      extension: 'exe',
      label: 'Windows Executable',
      category: 'installer',
    });
    expect(describeDocumentFile('deck.pdf', 'application/pdf')).toEqual({
      extension: 'pdf',
      label: 'PDF Document',
      category: 'document',
    });
    expect(describeDocumentFile('bundle.zip', 'application/zip')).toEqual({
      extension: 'zip',
      label: 'ZIP Archive',
      category: 'archive',
    });
    expect(describeDocumentFile('shot.png', 'image/png')).toEqual({
      extension: 'png',
      label: 'PNG Image',
      category: 'image',
    });
    expect(describeDocumentFile('blob', 'application/octet-stream')).toEqual({
      extension: '',
      label: 'Binary File',
      category: 'file',
    });
  });
});

describe('magic signatures, double extensions, and safety assessment', () => {
  it('detects common binary, executable, media, and markup signatures', () => {
    expect(detectMagicSignature(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]))).toBe('pe_executable');
    expect(detectMagicSignature(new Uint8Array([0x7f, 0x45, 0x4c, 0x46]))).toBe('elf_executable');
    expect(detectMagicSignature(new Uint8Array([0xcf, 0xfa, 0xed, 0xfe]))).toBe('macho_executable');
    expect(detectMagicSignature(ascii('xar!\x00\x1c'))).toBe('pkg_installer');
    expect(detectMagicSignature(ascii('#!/bin/sh\necho hi'))).toBe('shell_script');
    expect(detectMagicSignature(ascii('%PDF-1.7\n'))).toBe('pdf');
    expect(
      detectMagicSignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe('png');
    expect(detectMagicSignature(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(detectMagicSignature(ascii('GIF89a'))).toBe('gif');
    expect(detectMagicSignature(ascii('RIFF\x00\x00\x00\x00WEBP'))).toBe('webp');
    expect(detectMagicSignature(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]))).toBe('mp4');
    expect(detectMagicSignature(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]))).toBe('webm');
    expect(detectMagicSignature(ascii('  <!DOCTYPE html><html>'))).toBe('html_or_svg');
    expect(detectMagicSignature(ascii('<svg xmlns="http://www.w3.org/2000/svg">'))).toBe(
      'html_or_svg',
    );
    expect(detectMagicSignature(new Uint8Array([0xca, 0xfe, 0xba, 0xbe]))).toBe('macho_executable');
    expect(detectMagicSignature(new Uint8Array([0xfe, 0xed, 0xfa, 0xce]))).toBe('macho_executable');
    expect(detectMagicSignature(ascii('PK\x03\x04extra'))).toBe('zip');
    expect(detectMagicSignature(ascii('PK\x05\x06'))).toBe('zip');
    expect(detectMagicSignature(new Uint8Array([0x1f, 0x8b, 0x08]))).toBe('gzip');
    expect(detectMagicSignature(new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))).toBe(
      'sevenz',
    );
    expect(detectMagicSignature(ascii('Rar!\x1a\x07'))).toBe('rar');
    expect(detectMagicSignature(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toBe('ole2');
    expect(detectMagicSignature(ascii('GIF87a'))).toBe('gif');
    expect(detectMagicSignature(ascii('\uFEFF<!DOCTYPE html>'))).toBe('html_or_svg');
    expect(detectMagicSignature(ascii('<script>alert(1)</script>'))).toBe('html_or_svg');
    expect(detectMagicSignature(new Uint8Array([0x4d]))).toBe('unknown');
    expect(detectMagicSignature(new Uint8Array())).toBe('unknown');
  });

  it('flags disguised double extensions without false positives on version numbers or tar.gz', () => {
    expect(detectDoubleExtension('Q3-Report.pdf.exe')).toEqual({ decoy: 'pdf', actual: 'exe' });
    expect(detectDoubleExtension('photo.png.dmg')).toEqual({ decoy: 'png', actual: 'dmg' });
    expect(detectDoubleExtension('archive.tar.gz')).toBeNull();
    expect(detectDoubleExtension('Vision-1.2.3.dmg')).toBeNull();
  });

  it('produces honest safety verdicts for safe, executable, archive, web, and spoofed files', () => {
    const validPdf = assessDocumentSafety('brief.pdf', 'application/pdf', ascii('%PDF-1.7\n'));
    expect(validPdf).toMatchObject({
      level: 'safe',
      label: 'Verified format',
      verified: true,
      mismatch: false,
    });

    const spoofedExeAsPdf = assessDocumentSafety(
      'invoice.pdf',
      'application/pdf',
      new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
    );
    expect(spoofedExeAsPdf).toMatchObject({
      level: 'executable',
      label: 'File type mismatch',
      verified: true,
      mismatch: true,
    });

    const htmlAsPng = assessDocumentSafety(
      'photo.png',
      'image/png',
      ascii('<html><script>alert(1)</script></html>'),
    );
    expect(htmlAsPng).toMatchObject({
      level: 'caution',
      label: 'File type mismatch',
      verified: true,
      mismatch: true,
    });

    const badPng = assessDocumentSafety('photo.png', 'image/png', ascii('not a png at all'));
    expect(badPng).toMatchObject({
      level: 'caution',
      label: 'Format mismatch',
      verified: true,
      mismatch: true,
    });

    const doubleExt = assessDocumentSafety('report.pdf.exe', 'application/octet-stream');
    expect(doubleExt).toMatchObject({
      level: 'executable',
      label: 'Disguised executable',
      mismatch: true,
    });

    const dmg = assessDocumentSafety('Vision.dmg', 'application/x-apple-diskimage');
    expect(dmg).toMatchObject({
      level: 'executable',
      label: 'Executable file',
      mismatch: false,
    });

    const zip = assessDocumentSafety('bundle.zip', 'application/zip');
    expect(zip).toMatchObject({ level: 'caution', label: 'Archive', mismatch: false });

    const html = assessDocumentSafety('index.html', 'application/octet-stream');
    expect(html).toMatchObject({ level: 'caution', label: 'Web file', mismatch: false });

    const unknown = assessDocumentSafety('mystery.xyz', 'application/octet-stream');
    expect(unknown).toMatchObject({ level: 'caution', label: 'Unrecognised type' });

    const unverifiedPdf = assessDocumentSafety('brief.pdf', 'application/pdf');
    expect(unverifiedPdf).toMatchObject({
      level: 'safe',
      label: 'Standard file',
      verified: false,
      mismatch: false,
    });

    const zipAsPdf = assessDocumentSafety('invoice.pdf', 'application/pdf', ascii('PK\x03\x04'));
    expect(zipAsPdf).toMatchObject({
      level: 'caution',
      label: 'Format mismatch',
      verified: true,
      mismatch: true,
    });

    const macro = assessDocumentSafety(
      'macros.docm',
      'application/vnd.ms-word.document.macroenabled.12',
    );
    expect(macro).toMatchObject({
      level: 'caution',
      label: 'Check before opening',
      mismatch: false,
    });

    const fatMachOAsPng = assessDocumentSafety(
      'photo.png',
      'image/png',
      new Uint8Array([0xca, 0xfe, 0xba, 0xbe]),
    );
    expect(fatMachOAsPng).toMatchObject({
      level: 'executable',
      label: 'File type mismatch',
      verified: true,
      mismatch: true,
    });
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

describe('preview kinds and download headers', () => {
  it('enables safe previews within size caps and disables them for executables or mismatches', () => {
    const safe = { level: 'safe' as const, mismatch: false };
    const mismatched = { level: 'caution' as const, mismatch: true };
    const exec = { level: 'executable' as const, mismatch: false };

    expect(documentPreviewKind('application/pdf', 1024, safe)).toBe('pdf');
    expect(documentPreviewKind('application/pdf', PDF_PREVIEW_MAX_BYTES + 1, safe)).toBe('none');
    expect(documentPreviewKind('image/png', 1024, safe)).toBe('image');
    expect(documentPreviewKind('image/png', IMAGE_PREVIEW_MAX_BYTES + 1, safe)).toBe('none');
    expect(documentPreviewKind('video/mp4', 1024, safe)).toBe('video');
    expect(documentPreviewKind('audio/mpeg', 1024, safe)).toBe('audio');
    expect(documentPreviewKind('text/plain', 1024, safe)).toBe('text');
    expect(documentPreviewKind('text/plain', TEXT_PREVIEW_MAX_BYTES + 1, safe)).toBe('none');

    expect(documentPreviewKind('application/pdf', 1024, mismatched)).toBe('none');
    expect(documentPreviewKind('image/png', 1024, exec)).toBe('none');
    expect(documentPreviewKind('application/x-apple-diskimage', 1024, exec)).toBe('none');
  });

  it('serves safe passive media/PDF inline only when asked and keeps executables/mismatches as attachments', () => {
    expect(documentDisposition('application/pdf', true)).toBe('inline');
    expect(documentDisposition('application/pdf', false)).toBe('attachment');
    expect(documentDisposition('image/png', true)).toBe('inline');
    expect(documentDisposition('video/mp4', true)).toBe('inline');
    expect(documentDisposition('application/x-apple-diskimage', true)).toBe('attachment');
    expect(documentDisposition('application/octet-stream', true)).toBe('attachment');
    expect(documentDisposition('application/pdf', true, { level: 'caution', mismatch: true })).toBe(
      'attachment',
    );
    expect(
      documentDisposition('application/pdf', true, { level: 'executable', mismatch: true }),
    ).toBe('attachment');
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

describe('multi-file document bundles', () => {
  it('builds sensible default bundle titles within 200 characters', () => {
    expect(MAX_DOCUMENT_BUNDLE_FILES).toBe(50);
    expect(defaultBundleTitle(['Q3-Deck.pptx'])).toBe('Q3-Deck');
    expect(defaultBundleTitle(['Vision-2.0.dmg', 'notes.pdf', 'shot.png'])).toBe(
      'Vision-2.0 + 2 more',
    );
    expect(defaultBundleTitle([`${'a'.repeat(250)}.pdf`, 'b.pdf']).length).toBeLessThanOrEqual(200);
  });

  it('summarizes aggregate safety conservatively across mixed files', () => {
    const safePdf = assessDocumentSafety('brief.pdf', 'application/pdf', ascii('%PDF-1.7\n'));
    const safePng = assessDocumentSafety(
      'shot.png',
      'image/png',
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const dmg = assessDocumentSafety('Vision.dmg', 'application/x-apple-diskimage', ascii('dmg'));
    const zip = assessDocumentSafety('bundle.zip', 'application/zip', ascii('PK\x03\x04'));
    const spoofed = assessDocumentSafety(
      'invoice.pdf',
      'application/pdf',
      new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
    );

    expect(summarizeBundleSafety([safePdf, safePng])).toMatchObject({
      level: 'safe',
      label: 'All formats verified',
      verified: true,
      mismatch: false,
    });
    expect(summarizeBundleSafety([safePdf, zip])).toMatchObject({
      level: 'caution',
      label: 'Check before opening',
      mismatch: false,
    });
    expect(summarizeBundleSafety([safePdf, dmg])).toMatchObject({
      level: 'executable',
      label: 'Includes executable',
      mismatch: false,
    });
    expect(summarizeBundleSafety([dmg, dmg])).toMatchObject({
      level: 'executable',
      label: 'Executable files',
      mismatch: false,
    });
    expect(summarizeBundleSafety([safePdf, spoofed])).toMatchObject({
      level: 'executable',
      label: 'File type mismatch',
      mismatch: true,
    });
  });
});
