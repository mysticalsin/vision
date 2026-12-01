import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoutes } from '@/router';
import { json, renderRoutes } from './helpers';

const secret = 'x'.repeat(24);

const draft = {
  bid: {
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    title: 'harbour rfp',
    company: 'mantu',
    templateId: 'proposal-v1',
    templateVersion: 1,
    updatedAt: 1,
  },
  fields: [
    {
      id: 'buyer',
      label: 'Buyer',
      status: 'filled',
      value: 'TEST Harbour',
      reason: null,
      ownerSection: 'bid.qualify',
      rule: 'document',
      citation: { type: 'rfp', start: 0, end: 20, span: 'Buyer: TEST Harbour' },
    },
    {
      id: 'price',
      label: 'Pricing',
      status: 'empty',
      value: '',
      reason: 'Pricing stays empty until Pricing validates it',
      ownerSection: 'bid.pricing',
      rule: 'always_validate',
      citation: null,
    },
  ],
  coverage: { filled: 1, total: 2 },
  sources: { rfp: 'Buyer: TEST Harbour\n', context: '' },
  assets: [],
  review: null,
  pastWork: {
    origin: 'local-sample',
    note: 'These stories are a local sample. Spotlight Rev is not connected, so nothing was pulled from it.',
    title: 'The operations review, watched before the bid',
    summary: 'Mantu asked for the warehouse story in the room.',
    work: ['A short operations film cut for the review.'],
  },
};

beforeEach(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe('bid pipeline drop', () => {
  it('builds a proposal from a dropped RFP and does not show a model', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/api/me')) {
          return json({
            user: {
              id: '01B',
              email: 'ada@mantu.com',
              name: 'Ada',
              role: 'admin',
              sections: ['bid', 'bid.qualify', 'knowledge'],
            },
          });
        }
        if (path.endsWith('/api/notifications')) return json({ items: [], nextCursor: null });
        if (path.endsWith('/api/bids') && method === 'POST') return json(draft, 201);
        if (path.endsWith('/api/bids')) return json({ bids: [] });
        if (path.includes('/api/bids/')) return json(draft);
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );

    const user = userEvent.setup();
    renderRoutes(createRoutes, ['/bids']);
    const page = await screen.findByTestId('bids-page');
    expect(within(page).queryByRole('option', { name: 'Montu' })).not.toBeInTheDocument();
    expect(within(page).getByRole('option', { name: 'Mantu' })).toBeInTheDocument();
    expect(within(page).getByRole('option', { name: 'Amaris' })).toBeInTheDocument();
    expect(within(page).queryByLabelText('Provider')).not.toBeInTheDocument();
    expect(within(page).queryByLabelText('Key')).not.toBeInTheDocument();
    expect(within(page).queryByRole('button', { name: 'Save key' })).not.toBeInTheDocument();
    expect(page).not.toHaveTextContent('Anthropic');
    expect(page).not.toHaveTextContent('Gemini');
    expect(page).not.toHaveTextContent('Claude');
    expect(page).not.toHaveTextContent(secret);

    const file = new File(['Buyer: TEST Harbour\n'], 'harbour-rfp.txt', { type: 'text/plain' });
    await user.upload(within(page).getByLabelText('RFP'), file);
    const past = await screen.findByTestId('past-work');
    expect(past).toHaveAttribute('data-origin', 'local-sample');
    expect(past).toHaveTextContent('Spotlight Rev is not connected');
    expect(past).not.toHaveTextContent('Stories on this page were pulled from Spotlight Rev.');
    expect(past).toHaveTextContent('The operations review, watched before the bid');
    expect(screen.getByTestId('field-buyer')).toHaveTextContent('TEST Harbour');
    expect(screen.getByRole('heading', { level: 1, name: 'harbour rfp' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Landing page' })).toHaveAttribute(
      'href',
      '/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV/page',
    );
    expect(screen.getByRole('link', { name: 'PowerPoint' })).toHaveAttribute(
      'href',
      '/api/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV/answers/pptx',
    );
    expect(screen.getByRole('link', { name: 'Word document' })).toHaveAttribute(
      'href',
      '/api/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV/answers/docx',
    );
  });
});
