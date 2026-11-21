import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareKnowledgeFile } from './knowledge-ocr';

const { createWorker, renderPageAsImage, getDocumentProxy, extractText } = vi.hoisted(() => ({
  createWorker: vi.fn(),
  renderPageAsImage: vi.fn(),
  getDocumentProxy: vi.fn(),
  extractText: vi.fn(),
}));

vi.mock('tesseract.js', () => ({ createWorker }));
vi.mock('unpdf', () => ({ getDocumentProxy, renderPageAsImage, extractText }));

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
