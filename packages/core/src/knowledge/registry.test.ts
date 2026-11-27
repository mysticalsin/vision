import { describe, expect, it } from 'vitest';
import { clampBBox, clampSpan, type ParsedDocument } from './parsed.js';
import {
  createParserRegistry,
  rejectOverLimit,
  sniff,
  type FormatParser,
  type ParseContext,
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

  it('accepts a utf-8 head cut inside a character and still rejects a bad head', () => {
    const cafe = new TextEncoder().encode('café');
    const cut = cafe.slice(0, cafe.length - 1);
    expect(sniff(cut, 'text/plain')).toEqual({
      ok: true,
      mediaType: 'text/plain',
      via: 'utf8',
    });
    expect(sniff(cut, PDF)).toMatchObject({ ok: false, code: 'type_mismatch' });

    const emoji = new TextEncoder().encode('hi😀');
    for (const drop of [1, 2, 3]) {
      const head = emoji.slice(0, emoji.length - drop);
      expect(sniff(head, 'text/plain')).toMatchObject({ ok: true, mediaType: 'text/plain' });
    }

    expect(sniff(Uint8Array.of(0xff, 0xfe), 'text/plain')).toMatchObject({
      ok: false,
      code: 'unreadable',
    });
    expect(sniff(Uint8Array.of(0x80, 0x80, 0x80, 0x80), 'text/plain')).toMatchObject({
      code: 'unreadable',
    });
    expect(sniff(Uint8Array.of(0xe0, 0x80, 0x80), 'text/plain')).toMatchObject({
      code: 'unreadable',
    });
  });

  it('does not report a mid-character prefix of valid text as unreadable', () => {
    const alphabet = ['a', 'é', '你', '😀', ' ', '\n'];
    let seed = 6;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    for (let i = 0; i < 40; i += 1) {
      const chars = Array.from(
        { length: 1 + rnd(12) },
        () => alphabet[rnd(alphabet.length)] ?? 'a',
      ).join('');
      const bytes = new TextEncoder().encode(chars);
      for (let len = 0; len <= bytes.length; len += 1) {
        const result = sniff(bytes.subarray(0, len), 'text/plain');
        expect(result.ok === false && result.code === 'unreadable').toBe(false);
      }
    }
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

describe('registry parse limits', () => {
  const ctx: ParseContext = { signal: new AbortController().signal, sha256: 'ab'.repeat(32) };
  const sniffed = { ok: true as const, mediaType: 'text/plain' as const, via: 'utf8' as const };

  it('rejects a file over maxBytes before the parser runs', async () => {
    const seen = { calls: 0 };
    const registry = createParserRegistry([recordingParser(LIMITS, document(), seen)]);
    const result = await registry.parse(sniffed, 'worker', new Uint8Array(11), ctx);
    expect(result).toEqual({
      ok: false,
      code: 'too_large',
      message: 'That file is too large',
    });
    expect(seen.calls).toBe(0);
  });

  it('returns an in-limit document unchanged, including markup in the stored text', async () => {
    const stored = 'Harbour <script>alert(1)</script> & quay';
    const doc = document({
      bytes: 4,
      markdown: stored,
      blocks: [{ id: 'p1-b1', page: 1, kind: 'text', text: stored }],
    });
    const roomy: ParserLimits = { ...LIMITS, maxCharsPerPage: 10_000 };
    const registry = createParserRegistry([recordingParser(roomy, doc)]);
    const result = await registry.parse(sniffed, 'worker', new Uint8Array(4), ctx);
    expect(result).toBe(doc);
    if (!('markdown' in result)) throw new Error('expected a document');
    expect(result.markdown).toBe(stored);
  });

  it('truncates extra pages and warns pages_truncated', async () => {
    const doc = document({
      bytes: 4,
      markdown: 'ORIGINAL',
      pages: [1, 2, 3].map((n) => page(n)),
      blocks: [
        { id: 'p1-b1', page: 1, kind: 'text', text: 'Alpha' },
        { id: 'p2-b1', page: 2, kind: 'text', text: 'Beta' },
        { id: 'p3-b1', page: 3, kind: 'text', text: 'Gamma' },
      ],
      images: [{ id: 'img-3', page: 3 }],
    });
    const registry = createParserRegistry([recordingParser(LIMITS, doc)]);
    const result = await registry.parse(sniffed, 'worker', new Uint8Array(4), ctx);
    if (!('markdown' in result)) throw new Error('expected a document');
    expect(result.pages.map((item) => item.n)).toEqual([1, 2]);
    expect(result.blocks.map((block) => block.text)).toEqual(['Alpha', 'Beta']);
    expect(result.images).toEqual([]);
    expect(result.warnings).toEqual([{ code: 'pages_truncated' }]);
    expect(result.markdown).toBe('Alpha\n\nBeta');
    expect(doc.markdown).toBe('ORIGINAL');
    expect(doc.blocks).toHaveLength(3);
  });

  it('caps blocks and warns output_capped', async () => {
    const doc = document({
      bytes: 4,
      pages: [page(1)],
      blocks: [
        { id: 'p1-b1', page: 1, kind: 'text', text: 'A' },
        { id: 'p1-b2', page: 1, kind: 'text', text: 'B' },
        { id: 'p1-b3', page: 1, kind: 'text', text: 'C' },
      ],
    });
    const registry = createParserRegistry([recordingParser(LIMITS, doc)]);
    const result = await registry.parse(sniffed, 'worker', new Uint8Array(4), ctx);
    if (!('markdown' in result)) throw new Error('expected a document');
    expect(result.blocks.map((block) => block.text)).toEqual(['A', 'B']);
    expect(result.warnings).toEqual([{ code: 'output_capped' }]);
    expect(result.markdown).toBe('A\n\nB');
    expect(result.pages).toHaveLength(1);
  });

  it('trims each page to maxCharsPerPage and leaves a page that already fits', async () => {
    const fits = document({
      bytes: 4,
      markdown: 'kept',
      pages: [page(1), page(2)],
      blocks: [
        { id: 'p1-b1', page: 1, kind: 'text', text: 'a'.repeat(20) },
        { id: 'p2-b1', page: 2, kind: 'text', text: 'b'.repeat(20) },
      ],
    });
    const open = createParserRegistry([recordingParser(LIMITS, fits)]);
    expect(await open.parse(sniffed, 'worker', new Uint8Array(4), ctx)).toBe(fits);

    const doc = document({
      bytes: 4,
      pages: [page(1), page(2)],
      blocks: [
        { id: 'p1-b1', page: 1, kind: 'text', text: 'Alpha' },
        { id: 'p1-b2', page: 1, kind: 'text', text: '123456789012345678' },
        { id: 'p2-b1', page: 2, kind: 'text', text: 'b'.repeat(25) },
      ],
    });
    const registry = createParserRegistry([
      recordingParser({ ...LIMITS, maxBlocks: 5, maxPages: 5 }, doc),
    ]);
    const result = await registry.parse(sniffed, 'worker', new Uint8Array(4), ctx);
    if (!('markdown' in result)) throw new Error('expected a document');
    expect(result.blocks.map((block) => block.text)).toEqual([
      'Alpha',
      '123456789012345',
      'b'.repeat(20),
    ]);
    expect(result.warnings).toEqual([{ code: 'output_capped' }]);
    expect(result.markdown).toBe(`Alpha\n\n123456789012345\n\n${'b'.repeat(20)}`);
    expect(doc.blocks[1]?.text).toBe('123456789012345678');
  });

  it('does not end a capped page on a torn character', async () => {
    const emoji = 'Hello 😀';
    const doc = document({
      bytes: 4,
      pages: [page(1)],
      blocks: [{ id: 'p1-b1', page: 1, kind: 'text', text: emoji }],
    });
    const registry = createParserRegistry([
      recordingParser({ ...LIMITS, maxBlocks: 5, maxPages: 5, maxCharsPerPage: 7 }, doc),
    ]);
    const result = await registry.parse(sniffed, 'worker', new Uint8Array(4), ctx);
    if (!('markdown' in result)) throw new Error('expected a document');
    expect(result.blocks.map((block) => block.text)).toEqual(['Hello ']);
    expect(result.markdown).toBe('Hello ');
    expect(result.warnings).toEqual([{ code: 'output_capped' }]);
    const torn = [...result.markdown].some((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0xd800 && code <= 0xdfff;
    });
    expect(torn).toBe(false);
  });

  it('warns for both a dropped page and a block cap', async () => {
    const doc = document({
      bytes: 4,
      pages: [page(1), page(2), page(3)],
      blocks: [
        { id: 'p1-b1', page: 1, kind: 'text', text: 'A' },
        { id: 'p2-b1', page: 2, kind: 'text', text: 'B' },
        { id: 'p3-b1', page: 3, kind: 'text', text: 'C' },
      ],
    });
    const registry = createParserRegistry([
      recordingParser({ ...LIMITS, maxPages: 2, maxBlocks: 1, maxCharsPerPage: 20 }, doc),
    ]);
    const result = await registry.parse(sniffed, 'worker', new Uint8Array(4), ctx);
    if (!('markdown' in result)) throw new Error('expected a document');
    expect(result.pages.map((item) => item.n)).toEqual([1, 2]);
    expect(result.blocks.map((block) => block.text)).toEqual(['A']);
    expect(result.warnings).toEqual([{ code: 'pages_truncated' }, { code: 'output_capped' }]);
    expect(result.markdown).toBe('A');
  });

  it('returns unsupported when no parser claimed the sniffed type', async () => {
    const seen = { calls: 0 };
    const registry = createParserRegistry([recordingParser(LIMITS, document(), seen)]);
    const png = sniff(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), PNG);
    if (!png.ok) throw new Error('expected a sniff');
    expect(await registry.parse(png, 'worker', Uint8Array.of(1, 2, 3, 4), ctx)).toMatchObject({
      ok: false,
      code: 'unsupported',
      message: 'That file type is not supported',
    });
    expect(seen.calls).toBe(0);
  });
});

function page(n: number): ParsedDocument['pages'][number] {
  return { n, source: 'native', blank: false, low: false, corrected: false };
}

function document(
  partial: {
    bytes?: number;
    markdown?: string;
    pages?: ParsedDocument['pages'];
    blocks?: ParsedDocument['blocks'];
    images?: ParsedDocument['images'];
    warnings?: ParsedDocument['warnings'];
  } = {},
): ParsedDocument {
  return {
    schema: 1,
    parser: { id: 'text', version: '1' },
    mediaType: 'text/plain',
    sha256: 'ab'.repeat(32),
    bytes: partial.bytes ?? 4,
    pages: partial.pages ?? [page(1)],
    blocks: partial.blocks ?? [{ id: 'p1-b1', page: 1, kind: 'text', text: 'Quay' }],
    images: partial.images ?? [],
    markdown: partial.markdown ?? 'Quay',
    warnings: partial.warnings ?? [],
  };
}

function recordingParser(
  limits: ParserLimits,
  doc: ParsedDocument,
  seen?: { calls: number },
): FormatParser {
  return {
    id: 'text',
    version: '1',
    accepts: ['text/plain'],
    runtime: 'worker',
    limits,
    parse: () => {
      if (seen) seen.calls += 1;
      return Promise.resolve(doc);
    },
  };
}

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
