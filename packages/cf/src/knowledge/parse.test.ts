import { describe, expect, it } from 'vitest';
import {
  docxFixture,
  mdFixture,
  pdfFixture,
  pptxFixture,
  txtFixture,
  xlsxFixture,
} from './fixtures.js';
import { extractDocument } from './parse.js';

const PHRASE = 'Northwind keeps the regional proposal';

describe('knowledge parsers', () => {
  it.each([
    ['txt', txtFixture(), 'text/plain'],
    ['md', mdFixture(), 'text/markdown'],
    ['pdf', pdfFixture(), 'application/pdf'],
    [
      'docx',
      docxFixture(),
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    ['xlsx', xlsxFixture(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    [
      'pptx',
      pptxFixture(),
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ],
  ] as const)('extracts text from a %s fixture', async (_label, bytes, mediaType) => {
    const text = await extractDocument(bytes, mediaType);
    expect(text).toContain(PHRASE);
  });
});
