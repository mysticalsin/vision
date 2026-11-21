/**
 * The registry's stored markdown has to match the strings parseDocument already returns.
 * Zip caps are read from the parser that is running, not from one shared constant.
 */
import { describe, expect, it } from 'vitest';
import { parseDocument } from './parse.js';
import { createDocxParser, docxParser, parseKnowledgeDocument } from './parsers.js';
import {
  docxFixture,
  mdFixture,
  pdfFixture,
  pptxFixture,
  txtFixture,
  xlsxFixture,
} from './fixtures.js';

const PHRASE = 'Northwind keeps the regional proposal';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const FIXTURES = [
  [txtFixture(), 'text/plain'],
  [mdFixture(), 'text/markdown'],
  [pdfFixture(), 'application/pdf'],
  [docxFixture(), DOCX],
  [xlsxFixture(), XLSX],
  [pptxFixture(), PPTX],
] as const;

describe('stored markdown', () => {
  it('matches today for every checked-in fixture and for markup the extractor keeps', async () => {
    for (const [bytes, mediaType] of FIXTURES) {
      const today = await parseDocument(bytes, mediaType);
      const parsed = await parseKnowledgeDocument(bytes, mediaType);
      expect(parsed.markdown).toBe(today);
      expect(parsed.schema).toBe(1);
      expect(parsed.blocks.every((block) => block.kind === 'text')).toBe(true);
      expect(today).toContain(PHRASE);
    }
    const markup = new TextEncoder().encode('Harbour <script>alert(1)</script> & quay\n');
    const today = await parseDocument(markup, 'text/plain');
    const parsed = await parseKnowledgeDocument(markup, 'text/plain');
    expect(today).toBe('Harbour <script>alert(1)</script> & quay\n');
    expect(parsed.markdown).toBe(today);
  });
});

describe('per-parser limits', () => {
  it('rejects a word package that passes the shared cap but not this parser cap', async () => {
    expect(docxParser.limits.maxZipEntries).toBe(64);
    expect(docxParser.limits.maxZipUncompressed).toBe(8 * 1024 * 1024);
    expect(docxParser.limits.maxZipRatio).toBe(100);
    expect(docxParser.limits.maxZipNameBytes).toBe(1024);
    const tight = createDocxParser({ ...docxParser.limits, maxZipEntries: 2 });
    const bytes = docxFixture();
    const ctx = { signal: new AbortController().signal, sha256: 'ab'.repeat(32) };
    await expect(tight.parse(bytes, ctx)).rejects.toThrow('That file is too large');
    const parsed = await docxParser.parse(bytes, ctx);
    expect(parsed.markdown).toContain(PHRASE);
  });
});
