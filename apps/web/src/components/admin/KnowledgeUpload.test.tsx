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

describe('KnowledgeUpload upload limit', () => {
  beforeEach(() => {
    prepare.mockReset();
    prepare.mockResolvedValue({ kind: 'direct' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('drops the bar when the server says too many requests', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          {
            error: {
              code: 'rate_limited',
              message: 'Too many requests',
              details: { retryAfterMs: 60000 },
            },
          },
          429,
        ),
      ),
    );
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    const file = new File(['Northwind keeps the regional proposal\n'], 'note-21.txt', {
      type: 'text/plain',
    });
    await user.upload(input, file);
    expect(await screen.findByText('Too many requests')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'note-21.txt' })).toHaveAttribute('value', '0');
  });

  it('fills the bar when the upload is stored', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ created: true, item: { id: '01ITEM' } }, 201)),
    );
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(
      input,
      new File(['Northwind keeps the regional proposal\n'], 'note-01.txt', {
        type: 'text/plain',
      }),
    );
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'note-01.txt' })).toHaveAttribute(
      'value',
      '100',
    );
  });
});
