import { screen } from '@testing-library/react';
import { PrepareError } from '@/lib/knowledge-ocr';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/helpers';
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

  it('announces a refusal and clears the bar', async () => {
    const user = userEvent.setup();
    prepare.mockRejectedValue(new PrepareError('That file is too large'));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is too large');
    expect((screen.getByRole('progressbar') as HTMLProgressElement).value).toBe(0);
  });

  it('announces recognising in a polite live region', async () => {
    const user = userEvent.setup();
    prepare.mockImplementation(() => new Promise(() => undefined));
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByText('Recognising')).toHaveAttribute('aria-live', 'polite');
  });
});
