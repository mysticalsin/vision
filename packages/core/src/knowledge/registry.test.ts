import { describe, expect, it } from 'vitest';
import { clampBBox, clampSpan } from './parsed.js';
import {
  createParserRegistry,
  rejectOverLimit,
  sniff,
  type FormatParser,
  type ParserLimits,
  type SupportedMediaType,
} from './registry.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF = 'application/pdf';
const PNG = 'image/png';

const LIMITS: ParserLimits = {
  maxBytes: 10,
  maxBlocks: 2,
  maxCharsPerPage: 20,
  maxPages: 2,
};

function enc(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function fake(
  runtime: FormatParser['runtime'],
  accepts: readonly SupportedMediaType[] = ['text/plain'],
): FormatParser {
  return {
    id: 'text',
    version: '1',
    accepts,
    runtime,
    limits: LIMITS,
    parse: () => Promise.reject(new Error('not used')),
  };
}

describe('sniff', () => {
  it('rejects OLE2 as legacy office and tells the person to save as docx or pptx', () => {
    const ole = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    expect(sniff(ole, 'application/msword')).toEqual({
      ok: false,
      code: 'legacy_office',
      message: 'Save it as .docx or .pptx and try again',
    });
    expect(sniff(ole, DOCX)).toEqual({
      ok: false,
      code: 'legacy_office',
      message: 'Save it as .docx or .pptx and try again',
    });
  });

  it('rejects a png declared as a pdf', () => {
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    expect(sniff(png, PDF)).toMatchObject({ ok: false, code: 'type_mismatch' });
  });

  it('trusts magic when the declared type agrees, and rejects an unknown declared type', () => {
    expect(sniff(Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d), PDF)).toEqual({
      ok: true,
      mediaType: PDF,
      via: 'magic',
    });
    expect(sniff(Uint8Array.of(0x50, 0x4b, 0x03, 0x04), DOCX)).toEqual({
      ok: true,
      mediaType: DOCX,
      via: 'magic',
    });
    expect(sniff(Uint8Array.of(0x50, 0x4b, 0x03, 0x04), PDF)).toMatchObject({
      ok: false,
      code: 'type_mismatch',
    });
    expect(sniff(enc('Harbour'), 'text/markdown')).toEqual({
      ok: true,
      mediaType: 'text/markdown',
      via: 'utf8',
    });
    expect(sniff(enc('Harbour'), 'text/html')).toMatchObject({ ok: false, code: 'unsupported' });
  });
});

describe('parser registry', () => {
  it('throws when two parsers claim the same type and runtime', () => {
    const first = fake('worker', ['text/plain', 'text/markdown']);
    const second = fake('worker', ['text/markdown']);
    expect(() => createParserRegistry([first, second])).toThrow(
      'Duplicate parser for text/markdown on worker',
    );
  });

  it('allows the same type on worker and browser, and freezes the registry', () => {
    const registry = createParserRegistry([fake('worker'), fake('browser')]);
    expect(Object.isFrozen(registry)).toBe(true);
    expect(Object.isFrozen(registry.list())).toBe(true);
    expect(registry.list()).toHaveLength(2);
    const found = registry.resolve({ ok: true, mediaType: 'text/plain', via: 'utf8' }, 'worker');
    expect(found).toBe(registry.list()[0]);
  });

  it('rejects a sniffed type no parser claimed', () => {
    const registry = createParserRegistry([fake('worker')]);
    const png = sniff(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), PNG);
    expect(png).toMatchObject({ ok: true, mediaType: PNG });
    if (!png.ok) throw new Error('expected a sniff');
    expect(registry.resolve(png, 'worker')).toMatchObject({
      ok: false,
      code: 'unsupported',
      message: 'That file type is not supported',
    });
  });

  it('enforces the limits object it is given', () => {
    const tight = LIMITS;
    const loose: ParserLimits = { maxBytes: 100, maxBlocks: 9, maxCharsPerPage: 80, maxPages: 4 };
    expect(rejectOverLimit({ bytes: 11 }, tight)).toEqual({
      ok: false,
      code: 'too_large',
      message: 'That file is too large',
    });
    expect(rejectOverLimit({ bytes: 11 }, loose)).toBeNull();
    expect(rejectOverLimit({ bytes: 10, pages: 3 }, tight)).toEqual({
      ok: false,
      code: 'too_large',
      message: 'That file is too large',
    });
    expect(rejectOverLimit({ bytes: 10, blocks: 3 }, tight)).toMatchObject({ code: 'too_large' });
    expect(rejectOverLimit({ bytes: 10, chars: 21 }, tight)).toMatchObject({ code: 'too_large' });
    expect(rejectOverLimit({ bytes: 10, pages: 2, blocks: 2, chars: 20 }, tight)).toBeNull();
  });
});

describe('bbox and spans', () => {
  it('clamps a box to integers in 0..1000', () => {
    expect(clampBBox([-1, 0.4, 1000.6, 4000])).toEqual([0, 0, 1000, 1000]);
    expect(clampBBox([Number.NaN, -0, 1000, 10.5])).toEqual([0, 0, 1000, 11]);
  });

  it('clamps a span to an integer in 1..50', () => {
    expect(clampSpan(0)).toBe(1);
    expect(clampSpan(1)).toBe(1);
    expect(clampSpan(50)).toBe(50);
    expect(clampSpan(51)).toBe(50);
    expect(clampSpan(1.6)).toBe(2);
  });
});
