/**
 * The in-app reader. The flag stays on Tesseract until a benchmark says otherwise.
 * WebGPU, a bad file, or a failed read uses Tesseract. Allow gates every model fetch.
 */
import { sha256HexBytes, toMarkdown } from '@vision/core';
import { describe, expect, it, vi } from 'vitest';
import {
  readBlobsWithEngine,
  runOcrEngine,
  toReviewedText,
  type OcrEngineOptions,
  type OcrPageInput,
} from './engine';
import type { OcrModelFile } from './manifest';

const ORIGIN = 'https://vision.test';
const PAGE: OcrPageInput = { bytes: Uint8Array.of(1, 2, 3, 4), mediaType: 'image/png' };
const PASSED = { glm: { cer: 0.05, wer: 0.08 }, tesseract: { cer: 0.2, wer: 0.3 } };
const WORSE = { glm: { cer: 0.5, wer: 0.08 }, tesseract: { cer: 0.2, wer: 0.3 } };

async function file(bytes: Uint8Array, sha256?: string): Promise<OcrModelFile> {
  return {
    repo: 'onnx-community/GLM-OCR-ONNX',
    revision: 'aea46198f09e3aa2b63422dd234f1cc66afffe52',
    path: 'config.json',
    bytes: bytes.byteLength,
    sha256: sha256 ?? (await sha256HexBytes(bytes)),
  };
}

function tesseract(text = 'tess line', confidence = 91) {
  return vi.fn(async () => [{ text, confidence }]);
}

async function run(overrides: Partial<OcrEngineOptions> & { files?: OcrModelFile[] } = {}) {
  const recogniseTesseract = overrides.recogniseTesseract ?? tesseract();
  return {
    recogniseTesseract,
    result: await runOcrEngine([PAGE], {
      allowed: true,
      origin: ORIGIN,
      webgpu: true,
      flag: 'tesseract',
      benchmark: null,
      recogniseTesseract,
      ...overrides,
    }),
  };
}

describe('runOcrEngine', () => {
  it('stays on Tesseract by default and does not fetch a model', async () => {
    const fetchImpl = vi.fn();
    const { result } = await run({ fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result).toMatchObject({
      status: 'done',
      document: {
        parser: {
          id: 'ocr-tesseract',
          engine: { name: 'tesseract', revision: '7.0.0' },
        },
      },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('stays on Tesseract when the benchmark has not passed, even if the flag asks for GLM', async () => {
    const fetchImpl = vi.fn();
    const { result } = await run({
      flag: 'glm',
      benchmark: null,
      webgpu: true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.document.parser.id).toBe('ocr-tesseract');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('stays on Tesseract when GLM does not beat Tesseract', async () => {
    const fetchImpl = vi.fn();
    const { result } = await run({
      flag: 'glm',
      benchmark: WORSE,
      webgpu: true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.document.parser.id).toBe('ocr-tesseract');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('falls back to Tesseract when WebGPU is absent and does not fetch', async () => {
    const fetchImpl = vi.fn();
    const { result } = await run({
      flag: 'glm',
      benchmark: PASSED,
      webgpu: false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.status).toBe('fallback');
    if (result.status !== 'fallback') return;
    expect(result.reason).toBe('This browser cannot run the in-app reader.');
    expect(result.reason.toLowerCase()).not.toContain(['cloud', 'flare'].join(''));
    expect(result.document.parser).toMatchObject({
      id: 'ocr-tesseract',
      engine: { name: 'tesseract', revision: '7.0.0' },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not fetch before Allow', async () => {
    const payload = new TextEncoder().encode('weights');
    const fetchImpl = vi.fn();
    const open = vi.fn();
    vi.stubGlobal('caches', { open });
    vi.stubGlobal('indexedDB', { open: vi.fn() });
    const { result } = await run({
      allowed: false,
      flag: 'glm',
      benchmark: PASSED,
      webgpu: true,
      files: [await file(payload)],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toEqual({ status: 'needs-allow', totalBytes: payload.byteLength });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('falls back to Tesseract when a model file does not match its checksum', async () => {
    const payload = new TextEncoder().encode('tampered');
    const fetchImpl = vi.fn(async () => new Response(payload));
    const infer = vi.fn();
    const { result } = await run({
      flag: 'glm',
      benchmark: PASSED,
      webgpu: true,
      allowed: true,
      files: [await file(payload, 'ab'.repeat(32))],
      fetchImpl: fetchImpl as unknown as typeof fetch,
      infer,
    });
    expect(result.status).toBe('fallback');
    if (result.status !== 'fallback') return;
    expect(result.reason).toBe('A model file did not match its checksum.');
    expect(result.document.parser.engine).toEqual({ name: 'tesseract', revision: '7.0.0' });
    expect(infer).not.toHaveBeenCalled();
  });

  it('falls back to Tesseract when the reader throws', async () => {
    const payload = new TextEncoder().encode('weights');
    const fetchImpl = vi.fn(async () => new Response(payload));
    const { result } = await run({
      flag: 'glm',
      benchmark: PASSED,
      webgpu: true,
      allowed: true,
      files: [await file(payload)],
      fetchImpl: fetchImpl as unknown as typeof fetch,
      infer: async () => {
        throw new Error('gpu lost');
      },
    });
    expect(result.status).toBe('fallback');
    if (result.status !== 'fallback') return;
    expect(result.reason).toBe('The in-app reader failed.');
    expect(result.document.parser.id).toBe('ocr-tesseract');
  });

  it('reports the GLM revision when the gate is open and the read succeeds', async () => {
    const payload = new TextEncoder().encode('weights');
    const events: { phase: string; page?: number; pages?: number }[] = [];
    const { result } = await run({
      flag: 'glm',
      benchmark: PASSED,
      webgpu: true,
      allowed: true,
      files: [await file(payload)],
      fetchImpl: (async () => new Response(payload)) as unknown as typeof fetch,
      onProgress: (event) => events.push(event),
      infer: async () => ({ text: 'Harbour note', tokens: ['Harbour', 'note'], confidence: 92 }),
    });
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.document.parser).toEqual({
      id: 'ocr-glm',
      version: '4.3.2',
      engine: {
        name: 'glm-ocr',
        revision: 'aea46198f09e3aa2b63422dd234f1cc66afffe52',
      },
    });
    expect(result.document.markdown).toBe('Harbour note');
    expect(result.document.pages[0]).toMatchObject({
      n: 1,
      source: 'ocr',
      confidence: 92,
      low: false,
    });
    expect(result.document.sha256).toBe(await sha256HexBytes(PAGE.bytes));
    expect(events).toContainEqual({ phase: 'read', page: 1, pages: 1 });
  });

  it('keeps the 80 cutoff: a lower page is low and is still reviewable', async () => {
    const payload = new TextEncoder().encode('weights');
    const { result } = await run({
      flag: 'glm',
      benchmark: PASSED,
      webgpu: true,
      allowed: true,
      files: [await file(payload)],
      fetchImpl: (async () => new Response(payload)) as unknown as typeof fetch,
      infer: async () => ({ text: 'faint', tokens: ['faint'], confidence: 79 }),
    });
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.document.pages[0]).toMatchObject({ confidence: 79, low: true });
    expect(result.document.warnings).toContainEqual({ code: 'low_confidence', page: 1 });
    expect(toReviewedText(result.document)).toMatchObject({
      kind: 'review',
      confidence: 79,
      text: 'faint',
      pages: [{ page: 1, confidence: 79 }],
    });
  });

  it('treats a missing confidence as low rather than inventing a high score', async () => {
    const payload = new TextEncoder().encode('weights');
    const { result } = await run({
      flag: 'glm',
      benchmark: PASSED,
      webgpu: true,
      allowed: true,
      files: [await file(payload)],
      fetchImpl: (async () => new Response(payload)) as unknown as typeof fetch,
      infer: async () => ({ text: 'unread', tokens: ['unread'], confidence: null }),
    });
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.document.pages[0]).toMatchObject({ confidence: 0, low: true });
  });

  it('stops a repeated 35-gram and records repetition_stopped', async () => {
    const gram = Array.from({ length: 35 }, (_, index) => `w${index}`);
    const payload = new TextEncoder().encode('weights');
    const { result } = await run({
      flag: 'glm',
      benchmark: PASSED,
      webgpu: true,
      allowed: true,
      files: [await file(payload)],
      fetchImpl: (async () => new Response(payload)) as unknown as typeof fetch,
      infer: async () => ({
        text: gram.concat(gram).join(' '),
        tokens: gram.concat(gram),
        confidence: 96,
      }),
    });
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    expect(result.document.warnings).toContainEqual({ code: 'repetition_stopped', page: 1 });
    expect(result.document.blocks[0]?.text).toBe(gram.join(' '));
  });

  it('cancels before any model fetch when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn();
    const infer = vi.fn();
    const { result } = await run({
      flag: 'glm',
      benchmark: PASSED,
      webgpu: true,
      allowed: true,
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      infer,
    });
    expect(result).toEqual({ status: 'cancelled' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(infer).not.toHaveBeenCalled();
  });

  it('escapes links, images, schemes, backticks and headings from the model', async () => {
    const text = 'click [a](javascript:alert(1))\n![x](data:text/html,hi)\n`code`\n# Heading';
    const payload = new TextEncoder().encode('weights');
    const { result } = await run({
      flag: 'glm',
      benchmark: PASSED,
      webgpu: true,
      allowed: true,
      files: [await file(payload)],
      fetchImpl: (async () => new Response(payload)) as unknown as typeof fetch,
      infer: async () => ({ text, tokens: text.split(/\s+/), confidence: 96 }),
    });
    expect(result.status).toBe('done');
    if (result.status !== 'done') return;
    const { markdown, ...rest } = result.document;
    expect(markdown).toBe(toMarkdown(rest));
    expect(markdown).toContain('javascript\\:');
    expect(markdown).toContain('\\!\\[x\\]');
    expect(markdown).toContain('\\`code\\`');
    expect(markdown).toContain('\\# Heading');
    expect(markdown).not.toContain('](javascript:');
    expect(toReviewedText(result.document).text).toBe(markdown);
  });

  it('refuses a page past the pixel or canvas limit before fetching', async () => {
    const fetchImpl = vi.fn();
    const infer = vi.fn();
    const result = await runOcrEngine(
      [
        { bytes: png(5000, 10), mediaType: 'image/png' },
        { bytes: png(3000, 2000), mediaType: 'image/png' },
      ],
      {
        allowed: true,
        origin: ORIGIN,
        webgpu: true,
        flag: 'glm',
        benchmark: PASSED,
        recogniseTesseract: tesseract('kept'),
        fetchImpl: fetchImpl as unknown as typeof fetch,
        infer,
      },
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(infer).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'fallback', reason: 'A page is too large to read.' });
  });

  it('refuses more than 200 pages before fetching', async () => {
    const fetchImpl = vi.fn();
    const infer = vi.fn();
    const result = await runOcrEngine(
      Array.from({ length: 201 }, () => PAGE),
      {
        allowed: true,
        origin: ORIGIN,
        webgpu: true,
        flag: 'glm',
        benchmark: PASSED,
        recogniseTesseract: tesseract('kept'),
        fetchImpl: fetchImpl as unknown as typeof fetch,
        infer,
      },
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(infer).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'fallback',
      reason: 'There are too many pages to read.',
    });
  });

  it('loads the reader once for the document and disposes it', async () => {
    const dispose = vi.fn(async () => undefined);
    const read = vi.fn(async () => ({ text: 'line', tokens: ['line'], confidence: 95 }));
    const loadReader = vi.fn(async () => ({ read, dispose }));
    const infer = vi.fn(async () => ({ text: 'line', tokens: ['line'], confidence: 95 }));
    const payload = new TextEncoder().encode('weights');
    const result = await runOcrEngine([PAGE, PAGE], {
      allowed: true,
      origin: ORIGIN,
      webgpu: true,
      flag: 'glm',
      benchmark: PASSED,
      recogniseTesseract: tesseract(),
      files: [await file(payload)],
      fetchImpl: (async () => new Response(payload)) as unknown as typeof fetch,
      infer,
      loadReader,
    });
    expect(loadReader).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(infer).not.toHaveBeenCalled();
    expect(result.status).toBe('done');
  });

  it('does not repeat the fallback text once per page', async () => {
    const blobs = [
      new Blob([Uint8Array.of(1)], { type: 'image/png' }),
      new Blob([Uint8Array.of(2)], { type: 'image/png' }),
    ];
    const review = await readBlobsWithEngine(blobs, () => undefined, async () => ({
      kind: 'review',
      text: 'once only',
      confidence: 90,
      script: null,
      language: null,
      pages: [
        { page: 1, confidence: 90, script: null, language: null },
        { page: 2, confidence: 88, script: null, language: null },
      ],
    }));
    expect(review.text.split('once only')).toHaveLength(2);
  });
});

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([73, 72, 68, 82], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}
