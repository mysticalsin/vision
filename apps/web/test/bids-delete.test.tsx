import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '@/router';
import { MEMBER, json, renderRoutes, signedInAs, stubApi } from './helpers';

// jsdom has no ResizeObserver, which Radix's checkbox measures with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const BID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const OTHER = '01ARZ3NDEKTSV4RRFFQ69G5FB1';

const summary = (id: string, title: string) => ({
  id,
  title,
  company: 'mantu' as const,
  updatedAt: 1_700_000_000_000,
  coverage: { filled: 0, total: 1 },
});

const draft = {
  bid: {
    id: BID,
    title: 'TEST harbour bid',
    company: 'mantu' as const,
    templateId: 'proposal-v1',
    templateVersion: 1,
    updatedAt: 1_700_000_000_000,
  },
  fields: [
    {
      id: 'price',
      label: 'Pricing',
      status: 'empty' as const,
      value: '',
      reason: 'Pricing stays empty until Pricing validates it',
      ownerSection: 'bid.pricing',
      rule: 'always_validate',
      citation: null,
    },
  ],
  coverage: { filled: 0, total: 1 },
  sources: { rfp: 'Not in the span', context: '' },
  assets: [],
  review: null,
};

const owner = { ...MEMBER, sections: ['bid', 'platform.admin'] as const };

describe('bid delete screen', () => {
  it('asks before deleting, and cancel leaves the bid', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [summary(BID, 'TEST harbour bid')] }),
      [`/api/bids/${BID}`]: () => json(draft),
    });
    renderRoutes(createRoutes, [`/bids/${BID}`]);
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('dialog', { name: 'Delete this bid?' })).toBeInTheDocument();
    expect(screen.getByText("This can't be undone.")).toBeInTheDocument();
    expect(screen.getByText(/stays in Knowledge/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'TEST harbour bid' })).toBeInTheDocument();
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('DELETE');
  });

  it('drops a deleted bid from the list cache while that read is still in flight', async () => {
    const user = userEvent.setup();
    let deleted = false;
    let releaseList: ((response: Response) => void) | undefined;
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids': () =>
        json({
          bids: [summary(BID, 'TEST harbour bid'), summary(OTHER, 'TEST second bid')],
        }),
      [`/api/bids/${BID}`]: () => json(draft),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      const method = init?.method ?? 'GET';
      if (method === 'DELETE') {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      if (deleted && method === 'GET' && path === '/api/bids') {
        return new Promise((resolve) => {
          releaseList = resolve;
        });
      }
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    const view = renderRoutes(createRoutes, ['/bids']);
    const ids = () =>
      view.client
        .getQueryData<{ data: { id: string }[] }>(['bids', 'list'])
        ?.data.map((row) => row.id);
    try {
      await user.click(await screen.findByRole('link', { name: 'TEST harbour bid' }));
      await user.click(await screen.findByRole('button', { name: 'Delete' }));
      await user.click(screen.getByRole('button', { name: 'Delete this bid' }));
      await screen.findByRole('heading', { name: 'Bid Pipeline' });
      await waitFor(() => {
        expect(ids()).not.toContain(BID);
      });
      expect(screen.queryByRole('link', { name: 'TEST harbour bid' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'TEST second bid' })).toBeInTheDocument();
      releaseList?.(
        json({
          bids: [summary(BID, 'TEST harbour bid'), summary(OTHER, 'TEST second bid')],
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(ids()).not.toContain(BID);
      expect(screen.queryByRole('link', { name: 'TEST harbour bid' })).not.toBeInTheDocument();
    } finally {
      releaseList?.(json({ bids: [summary(OTHER, 'TEST second bid')] }));
    }
  });

  it('does not keep a bid from a list read that started before the delete', async () => {
    const user = userEvent.setup();
    let releaseList: ((response: Response) => void) | undefined;
    let listReads = 0;
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () => json(draft),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      const method = init?.method ?? 'GET';
      if (method === 'DELETE') return new Response(null, { status: 204 });
      if (method === 'GET' && path === '/api/bids') {
        listReads += 1;
        if (listReads === 1) {
          return new Promise((resolve) => {
            releaseList = resolve;
          });
        }
        return json({ bids: [] });
      }
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    const view = renderRoutes(createRoutes, ['/bids']);
    await view.router.navigate(`/bids/${BID}`);
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete this bid' }));
    await screen.findByRole('heading', { name: 'Bid Pipeline' });
    releaseList?.(json({ bids: [summary(BID, 'TEST harbour bid')] }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('link', { name: 'TEST harbour bid' })).not.toBeInTheDocument();
    expect(
      view.client
        .getQueryData<{ data: { id: string }[] }>(['bids', 'list'])
        ?.data.map((row) => row.id) ?? [],
    ).not.toContain(BID);
  });

  it('loads the list after delete when that list was never opened', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [] }),
      [`/api/bids/${BID}`]: () => json(draft),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    renderRoutes(createRoutes, [`/bids/${BID}`]);
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete this bid' }));
    expect(await screen.findByText('No bids')).toBeInTheDocument();
  });
});

describe('bid pricing', () => {
  it('shows a pricing error on the pricing field', async () => {
    const user = userEvent.setup();
    stubApi({
      ...signedInAs(owner),
      '/api/bids': () => json({ bids: [summary(BID, 'TEST harbour bid')] }),
      [`/api/bids/${BID}`]: () => json(draft),
      [`/api/bids/${BID}/fields/price/validate`]: () =>
        json({ error: { code: 'validation', message: 'The value is not in the cited span' } }, 400),
    });
    renderRoutes(createRoutes, [`/bids/${BID}`]);
    await user.click(await screen.findByRole('button', { name: /Add a value/ }));
    await user.type(await screen.findByLabelText('Value'), 'Not in the span');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const field = await screen.findByRole('alert');
    expect(field).toHaveTextContent('That value is not inside this range');
    expect(screen.getByTestId('field-price')).toContainElement(field);
    expect(screen.getByTestId('field-price')).toHaveAttribute('data-status', 'empty');
  });
});
