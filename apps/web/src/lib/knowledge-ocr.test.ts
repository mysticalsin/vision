import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareKnowledgeFile, recogniseDocument } from './knowledge-ocr';

const { createWorker, renderPageAsImage, getDocumentProxy, extractText, readPageMock } = vi.hoisted(
  () => ({
    createWorker: vi.fn(),
    renderPageAsImage: vi.fn(),
    getDocumentProxy: vi.fn(),
    extractText: vi.fn(),
    readPageMock: vi.fn(),
  }),
);

vi.mock('tesseract.js', () => ({ createWorker }));
vi.mock('unpdf', () => ({ getDocumentProxy, renderPageAsImage, extractText }));
vi.mock('@/lib/ocr/run', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ocr/run')>();
  return {
    ...actual,
    readPage: (...args: Parameters<typeof actual.readPage>) => readPageMock(...args),
  };
});

function part(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const ONE_PIXEL = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

describe('renderPageAsImage return handling', () => {
  const slack = new Uint8Array(ONE_PIXEL.byteLength + 6);
  slack.fill(0xab);
  slack.set(ONE_PIXEL, 3);
  const rendered = slack.subarray(3, 3 + ONE_PIXEL.byteLength);
  const seen: unknown[] = [];
  const pageImages: Blob[] = [];
  const RealBlob = globalThis.Blob;

  beforeEach(() => {
    seen.length = 0;
    pageImages.length = 0;
    getDocumentProxy.mockResolvedValue({
      numPages: 1,
      getPage: async () => ({ getViewport: () => ({ width: 800, height: 1000 }) }),
      destroy: async () => undefined,
    });
    renderPageAsImage.mockResolvedValue(rendered);
    extractText.mockResolvedValue({ text: '', totalPages: 1 });
    readPageMock.mockImplementation(async (_worker: unknown, image: Blob) => {
      pageImages.push(image);
      return {
        text: 'Northwind keeps the regional proposal',
        confidence: 92,
        table: false,
        steps: [],
        pipelineBytes: 0,
      };
    });
    createWorker.mockImplementation(async (langs: string) => {
      if (langs === 'osd') {
        return {
          detect: async () => ({ data: { script: 'Latin' } }),
          recognize: async () => ({ data: { text: '', confidence: 0, blocks: null } }),
          reinitialize: async () => undefined,
          terminate: async () => undefined,
        };
      }
      return {
        detect: async () => ({ data: { script: null } }),
        recognize: async () => ({
          data: { text: 'Northwind keeps the regional proposal', confidence: 92, blocks: null },
        }),
        reinitialize: async () => undefined,
        terminate: async () => undefined,
      };
    });
    vi.stubGlobal(
      'Blob',
      class extends RealBlob {
        constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
          if (options?.type === 'image/png') seen.push(parts?.[0]);
          super(parts, options);
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    createWorker.mockReset();
    renderPageAsImage.mockReset();
    getDocumentProxy.mockReset();
    extractText.mockReset();
    readPageMock.mockReset();
  });

  it('copies the Uint8Array view into a PNG blob of those bytes only', async () => {
    expect(rendered.byteOffset).toBeGreaterThan(0);
    const file = new File([Uint8Array.of(0x25, 0x50, 0x44, 0x46)], 'scan.pdf', {
      type: 'application/pdf',
    });

    await recogniseDocument(file, () => undefined);

    expect(renderPageAsImage).toHaveBeenCalledWith(expect.any(Uint8Array), 1, { width: 1400 });
    expect(seen).toHaveLength(1);
    const firstPart = seen[0];
    expect(firstPart).toBeInstanceOf(Uint8Array);
    const view = firstPart as Uint8Array;
    // A BlobPart is a Uint8Array backed by its own ArrayBuffer. The raw return is not.
    expect(view.byteOffset).toBe(0);
    expect(view.buffer.byteLength).toBe(view.byteLength);
    expect(Array.from(view)).toEqual(Array.from(rendered));
    expect(pageImages).toHaveLength(1);
    const handedToOcr = new Uint8Array(await pageImages[0]!.arrayBuffer());
    expect(Array.from(handedToOcr)).toEqual(Array.from(rendered));
    expect(handedToOcr).not.toContain(0xab);
  });
});

describe('prepareKnowledgeFile guards', () => {
  afterEach(() => {
    vi.useRealTimers();
    createWorker.mockReset();
    renderPageAsImage.mockReset();
    getDocumentProxy.mockReset();
    extractText.mockReset();
  });

  it('refuses a declared 30000 by 30000 image before script detection', async () => {
    const file = new File([part(png(30_000, 30_000))], 'big.png', { type: 'image/png' });
    await expect(prepareKnowledgeFile(file, () => undefined)).rejects.toThrow(
      'That file is too large',
    );
    expect(createWorker).not.toHaveBeenCalled();
  });

  it('says no text was found when script detection sees too little', async () => {
    createWorker.mockResolvedValue({
      detect: async () => {
        throw new Error('Too few characters. Skipping this page');
      },
      terminate: async () => undefined,
    });
    const file = new File([part(ONE_PIXEL)], 'dot.png', { type: 'image/png' });
    await expect(prepareKnowledgeFile(file, () => undefined)).rejects.toThrow('No text found');
  });

  it('stops script detection that does not return', async () => {
    vi.useFakeTimers();
    let terminated = 0;
    createWorker.mockResolvedValue({
      detect: () => new Promise(() => undefined),
      terminate: async () => {
        terminated += 1;
      },
    });
    const file = new File([part(ONE_PIXEL)], 'dot.png', { type: 'image/png' });
    const pending = prepareKnowledgeFile(file, () => undefined);
    const assertion = expect(pending).rejects.toThrow('That file took too long');
    await vi.advanceTimersByTimeAsync(20_000);
    await assertion;
    expect(terminated).toBe(1);
  });

  it('refuses a PDF page whose raster would pass 40 megapixels', async () => {
    getDocumentProxy.mockResolvedValue({
      numPages: 1,
      getPage: async () => ({ getViewport: () => ({ width: 100, height: 100_000 }) }),
      destroy: async () => undefined,
    });
    extractText.mockResolvedValue({ text: '' });
    const file = new File([part(new TextEncoder().encode('%PDF-1.4\n'))], 'scan.pdf', {
      type: 'application/pdf',
    });
    await expect(prepareKnowledgeFile(file, () => undefined)).rejects.toThrow(
      'That file is too large',
    );
    expect(renderPageAsImage).not.toHaveBeenCalled();
    expect(createWorker).not.toHaveBeenCalled();
  });

  it('names a password PDF and a corrupt PDF differently', async () => {
    const file = new File([part(new TextEncoder().encode('%PDF-1.4\n'))], 'scan.pdf', {
      type: 'application/pdf',
    });
    getDocumentProxy.mockRejectedValue(
      Object.assign(new Error('locked'), { name: 'PasswordException' }),
    );
    await expect(prepareKnowledgeFile(file, () => undefined)).rejects.toThrow(
      'That PDF needs a password',
    );
    getDocumentProxy.mockRejectedValue(new Error('bad xref'));
    await expect(prepareKnowledgeFile(file, () => undefined)).rejects.toThrow(
      'That PDF could not be read',
    );
  });
});
