import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { json, renderWithProviders, stubApi } from '../../../test/helpers';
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

  it('keeps a reviewed upload after the page loads again', async () => {
    const user = userEvent.setup();
    const draft = {
      id: '01DRAFT000000000000000000',
      filename: 'scan.png',
      text: 'Harbour scan',
      recognized: 'Harbour scan',
      confidence: 90,
      pages: [{ page: 1, confidence: 90 }],
      script: null,
      language: 'eng',
    };
    prepare.mockResolvedValue({
      kind: 'review',
      text: draft.text,
      confidence: draft.confidence,
      pages: draft.pages,
      script: draft.script,
      language: draft.language,
    });
    const fetchMock = stubApi({
      '/api/admin/knowledge/drafts': () => json({ drafts: [], draft }),
    });
    const view = renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
    await waitFor(() => {
      const posted = fetchMock.mock.calls.some((call) => {
        const [url, init] = call as unknown as [unknown, RequestInit | undefined];
        return String(url).includes('/api/admin/knowledge/drafts') && init?.method === 'POST';
      });
      expect(posted).toBe(true);
    });
    view.unmount();
    stubApi({
      '/api/admin/knowledge/drafts': () => json({ drafts: [draft] }),
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    expect(await screen.findByDisplayValue('Harbour scan')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('shows an error when a reading comes back empty', async () => {
    const user = userEvent.setup();
    stubApi({ '/api/admin/knowledge/drafts': () => json({ drafts: [] }) });
    prepare.mockResolvedValue({
      kind: 'review',
      text: '',
      confidence: 0,
      pages: [],
      script: null,
      language: null,
    });
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    expect(await screen.findByText('Language not detected')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('shows which page is being read', async () => {
    const user = userEvent.setup();
    stubApi({ '/api/admin/knowledge/drafts': () => json({ drafts: [] }) });
    prepare.mockImplementation(
      (_file: File, onProgress: (ratio: number, detail?: string) => void) => {
        onProgress(0.5, 'Page 2 of 3');
        return new Promise(() => undefined);
      },
    );
    renderWithProviders(<KnowledgeUpload fields={fields} />);
    const input = document.querySelector('#knowledge-file');
    if (!(input instanceof HTMLInputElement)) throw new Error('missing file input');
    await user.upload(input, new File(['x'], 'scan.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText('Page 2 of 3')).toBeInTheDocument();
  });
});
