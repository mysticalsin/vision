import { describe, expect, it } from 'vitest';
import { buildChunks, transcriptWindows, visibleLine, visibleScreenText } from './indexing.js';
import { evenlySpaced } from './pipeline.js';

const seg = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text });

describe('visibleLine', () => {
  it('drops bidi marks from a transcript line', () => {
    expect(visibleLine('Welcome\u202e aboard')).toBe('Welcome aboard');
  });
});

describe('visibleScreenText', () => {
  it('drops bidi marks from on-screen text', () => {
    expect(visibleScreenText('Acme\u202e Logistics')).toBe('Acme Logistics');
  });
});

describe('transcriptWindows', () => {
  it('groups segments into windows of about 60 seconds', () => {
    const windows = transcriptWindows([
      seg(0, 20_000, 'one'),
      seg(20_000, 40_000, 'two'),
      seg(40_000, 59_000, 'three'),
      seg(60_000, 80_000, 'four'),
      seg(130_000, 140_000, 'five'),
    ]);
    expect(windows).toEqual([
      { startMs: 0, endMs: 59_000, text: 'one two three' },
      { startMs: 60_000, endMs: 80_000, text: 'four' },
      { startMs: 130_000, endMs: 140_000, text: 'five' },
    ]);
  });

  it('skips blank segments, sorts by start and returns nothing for no speech', () => {
    expect(transcriptWindows([])).toEqual([]);
    expect(transcriptWindows([seg(0, 1000, '   ')])).toEqual([]);
    expect(transcriptWindows([seg(5000, 6000, 'b'), seg(0, 1000, 'a')])).toEqual([
      { startMs: 0, endMs: 6000, text: 'a b' },
    ]);
  });
});

describe('buildChunks', () => {
  it('builds transcript, one-per-frame OCR and summary chunks with version-prefixed ids', () => {
    const chunks = buildChunks('V1', {
      transcript: [seg(0, 5000, 'hello')],
      ocr: [
        { atMs: 3000, text: 'Second', frameKey: 'f2' },
        { atMs: 500, text: 'First line', frameKey: 'f1' },
        { atMs: 500, text: 'Second line', frameKey: 'f1' },
        { atMs: 900, text: '  ', frameKey: 'blank' },
      ],
      summary: ' A summary. ',
    });
    expect(chunks).toEqual([
      { id: 'V1:t0', kind: 'transcript', startMs: 0, endMs: 5000, text: 'hello' },
      { id: 'V1:o0', kind: 'ocr', startMs: 500, endMs: 500, text: 'First line\nSecond line' },
      { id: 'V1:o1', kind: 'ocr', startMs: 3000, endMs: 3000, text: 'Second' },
      { id: 'V1:s', kind: 'summary', startMs: null, endMs: null, text: 'A summary.' },
    ]);
  });

  it('omits an empty summary', () => {
    expect(buildChunks('V1', { transcript: [], ocr: [], summary: '' })).toEqual([]);
    expect(buildChunks('V1', { transcript: [], ocr: [], summary: null })).toEqual([]);
  });
});

describe('evenlySpaced', () => {
  it('picks first and last and spreads the rest', () => {
    expect(evenlySpaced(10, 4)).toEqual([0, 3, 6, 9]);
    expect(evenlySpaced(3, 4)).toEqual([0, 1, 2]);
    expect(evenlySpaced(1, 4)).toEqual([0]);
    expect(evenlySpaced(0, 4)).toEqual([]);
    expect(evenlySpaced(60, 4)).toEqual([0, 20, 39, 59]);
  });
});
