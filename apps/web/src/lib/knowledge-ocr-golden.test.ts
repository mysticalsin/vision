/**
 * Characterization of the browser hand-off. Office and text files are uploaded as-is.
 * This screen does not invent a save-as sentence for .doc or .ppt.
 */
import { describe, expect, it } from 'vitest';
import { isPdfFile, prepareKnowledgeFile } from './knowledge-ocr';

describe('prepareKnowledgeFile golden', () => {
  it.each([
    ['legacy.doc', 'application/msword', null],
    ['legacy.ppt', 'application/vnd.ms-powerpoint', null],
    ['note.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', null],
    [
      'note.pptx',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      null,
    ],
    ['note.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', null],
    ['note.txt', 'text/plain', 'Harbour'],
    ['note.md', 'text/markdown', 'Harbour'],
  ])('passes %s through for the server to read', async (name, type, expectedText) => {
    const prepared = await prepareKnowledgeFile(
      new File(['Harbour'], name, { type }),
      () => undefined,
    );
    expect(prepared).toEqual({ kind: 'direct', text: expectedText });
  });

  it('treats a pdf name or a pdf type as a pdf, and nothing else', () => {
    expect(isPdfFile(new File(['x'], 'scan.pdf'))).toBe(true);
    expect(isPdfFile(new File(['x'], 'SCAN.PDF'))).toBe(true);
    expect(isPdfFile(new File(['x'], 'scan.bin', { type: 'application/pdf' }))).toBe(true);
    expect(isPdfFile(new File(['x'], 'legacy.doc', { type: 'application/msword' }))).toBe(false);
    expect(isPdfFile(new File(['x'], 'legacy.ppt'))).toBe(false);
  });
});
