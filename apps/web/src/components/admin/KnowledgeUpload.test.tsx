import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, renderWithProviders } from '../../../test/helpers';
import { KnowledgeUpload } from './KnowledgeUpload';

const prepare = vi.hoisted(() => vi.fn());

vi.mock('@/lib/knowledge-ocr', () => ({
  prepareKnowledgeFile: prepare,
  recogniseDocument: vi.fn(),
  isPdfFile: () => false,
  PrepareError: class PrepareError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'PrepareError';
    }
  },
}));

const fields = {
  title: '',
  kind: 'proposal' as const,
  label: 'sales_knowledge' as const,
  confidentiality: 'internal' as const,
  region: '',
  client: '',
  sector: '',
  year: '',
};

describe('KnowledgeUpload low pages', () => {
  beforeEach(() => {
    prepare.mockReset();
  });

  it('marks a page at 79 and leaves a page at 80 unmarked', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({
      kind: 'review',
      text: 'Harbour',
      confidence: 79,
      pages: [
        { page: 1, confidence: 79 },
        { page: 2, confidence: 80 },
      ],
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(
      await screen.findByText('Page 1 may be misread. Check the text before using it.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Page 2 may be misread/)).not.toBeInTheDocument();
  });

  it('does not mark a page at 80', async () => {
    const user = userEvent.setup();
    prepare.mockResolvedValue({
      kind: 'review',
      text: 'Harbour',
      confidence: 80,
      pages: [{ page: 1, confidence: 80 }],
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByText('Confidence 80')).toBeInTheDocument();
    expect(screen.queryByText(/^Low/)).not.toBeInTheDocument();
  });
});

/** Same rule as `readUpload`: a file is too large only when its size is past 25 MiB. */
const KNOWLEDGE_BYTE_CAP = 25 * 1024 * 1024;

function fileOfSize(name: string, size: number): File {
  const file = new File(['a'], name, { type: 'text/plain' });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

describe('KnowledgeUpload refusal progress', () => {
  beforeEach(() => {
    prepare.mockReset();
    prepare.mockResolvedValue({ kind: 'direct' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function upload(file: File, response: Response) {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response),
    );
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, file);
    return screen.findByRole('progressbar', { name: file.name });
  }

  async function expectCleared(message: string, status: number) {
    const bar = await upload(
      new File(['a'], 'note.txt', { type: 'text/plain' }),
      json({ error: { code: 'validation', message } }, status),
    );
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(bar).toHaveAttribute('value', '0');
  }

  it('clears the bar when the file is too large', async () => {
    await expectCleared('That file is too large', 400);
  });

  it('clears the bar when the file cannot be read', async () => {
    await expectCleared('That file could not be read', 400);
  });

  it('clears the bar when the type is not supported', async () => {
    await expectCleared('That file type is not supported', 400);
  });

  it('clears the bar when the server answers 400', async () => {
    await expectCleared('That file is empty', 400);
  });

  it('clears the bar when the server answers 500', async () => {
    await expectCleared('Something went wrong. Try again.', 500);
  });

  it('fills the bar when the upload succeeds', async () => {
    const bar = await upload(
      new File(['hello'], 'note.txt', { type: 'text/plain' }),
      json({ created: true, item: {} }),
    );
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(bar).toHaveAttribute('value', '100');
  });

  it('fills the bar for a file at the size cap', async () => {
    const file = fileOfSize('cap.txt', KNOWLEDGE_BYTE_CAP);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const uploaded = (init?.body as FormData).get('file');
        if (!(uploaded instanceof File) || uploaded.size > KNOWLEDGE_BYTE_CAP) {
          return json({ error: { code: 'validation', message: 'That file is too large' } }, 400);
        }
        return json({ created: true, item: {} });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, file);
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'cap.txt' })).toHaveAttribute('value', '100');
  });

  it('clears the bar for a file one byte over the size cap', async () => {
    const file = fileOfSize('over.txt', KNOWLEDGE_BYTE_CAP + 1);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const uploaded = (init?.body as FormData).get('file');
        if (!(uploaded instanceof File) || uploaded.size > KNOWLEDGE_BYTE_CAP) {
          return json({ error: { code: 'validation', message: 'That file is too large' } }, 400);
        }
        return json({ created: true, item: {} });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, file);
    expect(await screen.findByText('That file is too large')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'over.txt' })).toHaveAttribute('value', '0');
  });
});
