/**
 * The browser parser for the in-app reader, and the flag that keeps Tesseract
 * as the default until a benchmark says GLM is ahead.
 */
import { describe, expect, it } from 'vitest';
import { sha256HexBytes } from '../crypto.js';
import {
  GLM_OCR_REVISION,
  OCR_ENGINE_FLAG,
  TRANSFORMERS_VERSION,
  createBrowserOcrRegistry,
  createOcrGlmParser,
  glmBeatsTesseract,
  selectOcrEngine,
} from './ocr-glm.js';

const PASSED = { glm: { cer: 0.05, wer: 0.08 }, tesseract: { cer: 0.2, wer: 0.3 } };
const WORSE = { glm: { cer: 0.4, wer: 0.08 }, tesseract: { cer: 0.2, wer: 0.3 } };

describe('ocr engine flag', () => {
  it('defaults to Tesseract until a passing benchmark is supplied with the flag', () => {
    expect(OCR_ENGINE_FLAG).toBe('tesseract');
    expect(selectOcrEngine({ webgpu: true, benchmark: null })).toBe('tesseract');
    expect(selectOcrEngine({ webgpu: true, benchmark: PASSED, flag: 'glm' })).toBe('glm');
    expect(selectOcrEngine({ webgpu: false, benchmark: PASSED, flag: 'glm' })).toBe('tesseract');
    expect(selectOcrEngine({ webgpu: true, benchmark: WORSE, flag: 'glm' })).toBe('tesseract');
    expect(selectOcrEngine({ webgpu: true, benchmark: null, flag: 'glm' })).toBe('tesseract');
    expect(glmBeatsTesseract(PASSED)).toBe(true);
    expect(glmBeatsTesseract(WORSE)).toBe(false);
  });
});

describe('ocr-glm parser', () => {
  it('registers ocr-glm for browser images and records the engine revision', async () => {
    const parser = createOcrGlmParser(async () => ({
      pages: [{ text: 'Harbour', tokens: ['Harbour'], confidence: 70 }],
    }));
    expect(parser.id).toBe('ocr-glm');
    expect(parser.version).toBe(TRANSFORMERS_VERSION);
    expect(parser.runtime).toBe('browser');
    expect(parser.accepts).toEqual(['image/png', 'image/jpeg']);
    const bytes = new TextEncoder().encode('png');
    const doc = await parser.parse(bytes, {
      signal: new AbortController().signal,
      sha256: await sha256HexBytes(bytes),
    });
    expect(doc.parser).toEqual({
      id: 'ocr-glm',
      version: '4.3.2',
      engine: { name: 'glm-ocr', revision: GLM_OCR_REVISION },
    });
    expect(GLM_OCR_REVISION).toBe('aea46198f09e3aa2b63422dd234f1cc66afffe52');
    expect(doc.pages[0]).toMatchObject({ confidence: 70, low: true, source: 'ocr' });
    expect(doc.warnings).toContainEqual({ code: 'low_confidence', page: 1 });
    expect(doc.markdown).toBe('Harbour');
  });

  it('accepts 80 and does not flag it', async () => {
    const parser = createOcrGlmParser(async () => ({
      pages: [{ text: 'Clear', tokens: ['Clear'], confidence: 80 }],
    }));
    const bytes = Uint8Array.of(1);
    const doc = await parser.parse(bytes, {
      signal: new AbortController().signal,
      sha256: await sha256HexBytes(bytes),
    });
    expect(doc.pages[0]).toMatchObject({ confidence: 80, low: false });
    expect(doc.warnings).toEqual([]);
  });

  it('resolves the default browser registry to Tesseract and GLM only when chosen', () => {
    const read = async () => ({
      pages: [{ text: 'x', tokens: ['x'], confidence: 90 }],
    });
    const readers = { glm: read, tesseract: read };
    const png = { ok: true as const, mediaType: 'image/png' as const, via: 'magic' as const };
    const fallback = createBrowserOcrRegistry(
      selectOcrEngine({ webgpu: true, benchmark: null }),
      readers,
    );
    expect(fallback.resolve(png, 'browser')).toMatchObject({ id: 'ocr-tesseract' });
    const glm = createBrowserOcrRegistry('glm', readers);
    expect(glm.resolve(png, 'browser')).toMatchObject({ id: 'ocr-glm' });
    expect(glm.list().map((parser) => parser.id)).toEqual(['ocr-glm']);
  });
});
