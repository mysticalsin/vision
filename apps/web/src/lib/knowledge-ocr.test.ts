import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareKnowledgeFile } from './knowledge-ocr';

const extractText = vi.hoisted(() => vi.fn());
const getDocumentProxy = vi.hoisted(() => vi.fn());
const renderPageAsImage = vi.hoisted(() => vi.fn());
const createWorker = vi.hoisted(() => vi.fn());

vi.mock('unpdf', () => ({
  extractText,
  getDocumentProxy,
  renderPageAsImage,
}));

vi.mock('tesseract.js', () => ({
  createWorker,
}));

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  ),
  (char) => char.charCodeAt(0),
);

function engine(script: string, text: string) {
  return {
    detect: vi.fn(async () => ({ data: { script } })),
    recognize: vi.fn(async () => ({ data: { text, confidence: 94 } })),
    reinitialize: vi.fn(async () => undefined),
    terminate: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  extractText.mockReset();
  getDocumentProxy.mockReset();
  renderPageAsImage.mockReset();
  createWorker.mockReset();
  renderPageAsImage.mockResolvedValue(PNG);
  getDocumentProxy.mockResolvedValue({ numPages: 1, destroy: async () => undefined });
});

describe('knowledge reading', () => {
  it('reads an image-only PDF when the text layer cannot be opened', async () => {
    extractText.mockRejectedValue(new Error('no text'));
    createWorker.mockImplementation(async (lang: string) =>
      lang === 'osd' ? engine('Latin', '') : engine('Latin', 'Harbour scan from the page'),
    );
    const prepared = await prepareKnowledgeFile(
      new File([PNG], 'scan.pdf', { type: 'application/pdf' }),
      () => undefined,
    );
    expect(prepared.kind).toBe('review');
    if (prepared.kind !== 'review') return;
    expect(prepared.text).toContain('Harbour');
  });

  it('reads each page of a PDF and names the page in progress', async () => {
    extractText.mockResolvedValue({ text: 'x' });
    getDocumentProxy.mockResolvedValue({ numPages: 2, destroy: async () => undefined });
    createWorker.mockImplementation(async (lang: string) =>
      lang === 'osd'
        ? engine('Latin', '')
        : engine('Latin', 'Northwind keeps the regional proposal'),
    );
    const details: string[] = [];
    const prepared = await prepareKnowledgeFile(
      new File([PNG], 'pages.pdf', { type: 'application/pdf' }),
      (_ratio, detail) => {
        if (detail) details.push(detail);
      },
    );
    expect(prepared.kind).toBe('review');
    expect(details).toContain('Page 1 of 2');
    expect(details).toContain('Page 2 of 2');
    expect(renderPageAsImage).toHaveBeenCalledTimes(2);
  });

  it('reads a JPEG photograph', async () => {
    createWorker.mockImplementation(async (lang: string) =>
      lang === 'osd' ? engine('Latin', '') : engine('Latin', 'Harbour photo caption text'),
    );
    const prepared = await prepareKnowledgeFile(
      new File([PNG], 'photo.jpg', { type: 'image/jpeg' }),
      () => undefined,
    );
    expect(prepared.kind).toBe('review');
    if (prepared.kind !== 'review') return;
    expect(prepared.text).toContain('Harbour');
  });

  it('reads an image inside a Word file', async () => {
    createWorker.mockImplementation(async (lang: string) =>
      lang === 'osd' ? engine('Latin', '') : engine('Latin', 'Harbour figure in the document'),
    );
    const prepared = await prepareKnowledgeFile(
      new File([bytesOf(officeZip('word/media/image1.png'))], 'figure.docx'),
      () => undefined,
    );
    expect(prepared.kind).toBe('review');
    if (prepared.kind !== 'review') return;
    expect(prepared.text).toContain('Harbour');
  });

  it('reads an image inside a PowerPoint file', async () => {
    createWorker.mockImplementation(async (lang: string) =>
      lang === 'osd' ? engine('Latin', '') : engine('Latin', 'Harbour figure on the slide'),
    );
    const prepared = await prepareKnowledgeFile(
      new File([bytesOf(officeZip('ppt/media/image1.jpeg'))], 'figure.pptx'),
      () => undefined,
    );
    expect(prepared.kind).toBe('review');
    if (prepared.kind !== 'review') return;
    expect(prepared.text).toContain('Harbour');
  });

  it('refuses a file over 25 MB before reading it', async () => {
    const file = new File([PNG], 'huge.png', { type: 'image/png' });
    Object.defineProperty(file, 'size', { value: 25 * 1024 * 1024 + 1 });
    await expect(prepareKnowledgeFile(file, () => undefined)).rejects.toThrow(
      'That file is too large',
    );
    expect(createWorker).not.toHaveBeenCalled();
  });

  it('says when the language cannot be detected instead of an empty review', async () => {
    createWorker.mockImplementation(async () => ({
      detect: vi.fn(async () => {
        throw new Error('osd');
      }),
      recognize: vi.fn(),
      reinitialize: vi.fn(),
      terminate: vi.fn(),
    }));
    await expect(
      prepareKnowledgeFile(new File([PNG], 'scan.png', { type: 'image/png' }), () => undefined),
    ).rejects.toThrow('Language not detected');
  });

  it('reads a Cyrillic scan with the Russian file', async () => {
    createWorker.mockImplementation(async (lang: string) =>
      lang === 'osd'
        ? engine('Cyrillic', '')
        : engine('Cyrillic', 'Северная гавань хранит региональное предложение'),
    );
    const prepared = await prepareKnowledgeFile(
      new File([PNG], 'scan.png', { type: 'image/png' }),
      () => undefined,
    );
    expect(prepared.kind).toBe('review');
    expect(createWorker.mock.calls.map((call) => call[0])).toContain('rus');
  });
});

function bytesOf(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}

/** A stored zip with one image entry and no document text. */
function officeZip(imageName: string): Uint8Array {
  const name = new TextEncoder().encode(imageName);
  const local = new Uint8Array(30 + name.length + PNG.length);
  const view = new DataView(local.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(8, 0, true);
  view.setUint32(18, PNG.length, true);
  view.setUint32(22, PNG.length, true);
  view.setUint16(26, name.length, true);
  local.set(name, 30);
  local.set(PNG, 30 + name.length);
  const central = new Uint8Array(46 + name.length);
  const dir = new DataView(central.buffer);
  dir.setUint32(0, 0x02014b50, true);
  dir.setUint16(10, 0, true);
  dir.setUint32(20, PNG.length, true);
  dir.setUint32(24, PNG.length, true);
  dir.setUint16(28, name.length, true);
  central.set(name, 46);
  const end = new Uint8Array(22);
  const tail = new DataView(end.buffer);
  tail.setUint32(0, 0x06054b50, true);
  tail.setUint16(8, 1, true);
  tail.setUint16(10, 1, true);
  tail.setUint32(12, central.length, true);
  tail.setUint32(16, local.length, true);
  const out = new Uint8Array(local.length + central.length + end.length);
  out.set(local, 0);
  out.set(central, local.length);
  out.set(end, local.length + central.length);
  return out;
}
