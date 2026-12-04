/**
 * The docx text cap is the same million-character XML cap as the other office readers.
 * These fixtures are generated. Nothing here is a checked-in customer document.
 */
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { OFFICE_READ_LIMITS, parseDocument } from './parse.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const OPEN =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>';
const CLOSE = '</w:t></w:r></w:p></w:body></w:document>';

function documentXml(text: string): string {
  return `${OPEN}${text}${CLOSE}`;
}

async function docx(xml: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file('word/document.xml', xml);
  return zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
}

describe('docx text cap at realistic sizes', () => {
  it('reads a proposal-length document that stays under the text cap', async () => {
    const text = 'Harbour quay '.repeat(6_000);
    const xml = documentXml(text);
    expect(text.length).toBeGreaterThan(50_000);
    expect(xml.length).toBeLessThan(OFFICE_READ_LIMITS.maxXmlChars);
    expect(await parseDocument(await docx(xml), DOCX)).toContain('Harbour quay');
  });

  it('refuses a document one character over the text cap', async () => {
    const text = 'a'.repeat(OFFICE_READ_LIMITS.maxXmlChars + 1 - OPEN.length - CLOSE.length);
    const xml = documentXml(text);
    expect(xml.length).toBe(OFFICE_READ_LIMITS.maxXmlChars + 1);
    await expect(parseDocument(await docx(xml), DOCX)).rejects.toThrow(/^That file is too large$/);
  });
});
