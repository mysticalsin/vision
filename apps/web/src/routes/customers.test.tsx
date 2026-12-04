import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { json, renderRoutes, stubApi } from '../../test/helpers';
import CustomersPage from './customers';

const GROUPED = 'Videos grouped by the customer they feature.';

describe('customers header', () => {
  it('names the page and leaves the count on each customer', async () => {
    stubApi({
      '/api/library/customers': () =>
        json({
          items: [{ id: 'c1', name: 'Northwind', videoCount: 2 }],
          nextCursor: null,
          total: 1,
        }),
    });
    renderRoutes([{ path: '/customers', element: <CustomersPage /> }], ['/customers']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Customers' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Northwind/ })).toBeInTheDocument();
    expect(screen.getByText('2 videos')).toBeInTheDocument();
    expect(screen.queryByText(GROUPED)).not.toBeInTheDocument();
  });
});

const PAGE = 50;

/** A synthetic directory. The first page never includes a name past index 49 unless `q` asks for it. */
function mockDirectory(total: number) {
  const names = Array.from({ length: total }, (_, i) => `Cust ${String(i).padStart(4, '0')}`);
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (!url.pathname.endsWith('/api/library/customers')) {
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    }
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const matched = q ? names.filter((name) => name.toLowerCase().includes(q)) : names;
    const start = Number(url.searchParams.get('cursor') ?? '0');
    const offset = Number.isFinite(start) ? start : 0;
    const slice = matched.slice(offset, offset + PAGE);
    return json({
      items: slice.map((name, i) => ({ id: `c${offset + i}`, name, videoCount: 1 })),
      nextCursor: offset + PAGE < matched.length ? String(offset + PAGE) : null,
      total: matched.length,
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderCustomers() {
  return renderRoutes([{ path: '/customers', element: <CustomersPage /> }], ['/customers']);
}

function directoryPage(start: number, total: number) {
  const slice = Array.from({ length: Math.min(PAGE, total - start) }, (_, i) => {
    const n = start + i;
    return { id: `c${n}`, name: `Cust ${String(n).padStart(4, '0')}`, videoCount: 1 };
  });
  return {
    items: slice,
    nextCursor: start + PAGE < total ? String(start + PAGE) : null,
    total,
  };
}

describe('customers directory', () => {
  it('keeps Load more focused while the next page loads, then moves to the first new row', async () => {
    const user = userEvent.setup();
    let release: (response: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        const start = Number(url.searchParams.get('cursor') ?? '0');
        const body = directoryPage(Number.isFinite(start) ? start : 0, 100);
        if (start === 0) return json(body);
        return new Promise<Response>((resolve) => {
          release = resolve;
        }).then(() => json(body));
      }),
    );
    renderCustomers();
    const more = await screen.findByRole('button', { name: /load more/i });
    more.focus();
    await user.keyboard('{Enter}');
    expect(more).toHaveAttribute('aria-busy', 'true');
    expect(more).not.toBeDisabled();
    expect(more).toHaveFocus();
    release(json(directoryPage(50, 100)));
    await waitFor(() => expect(screen.getByRole('link', { name: /Cust 0050/ })).toHaveFocus());
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument();
  });

  it('shows one page, the full count, and a keyboard Load more', async () => {
    const user = userEvent.setup();
    const fetchMock = mockDirectory(1500);
    renderCustomers();

    const more = await screen.findByRole('button', { name: /load more/i });
    expect(screen.getByRole('status', { name: '50 of 1,500 customers' })).toBeInTheDocument();
    expect(screen.getAllByRole('link')).toHaveLength(50);
    expect(screen.queryByRole('link', { name: /Cust 0050/ })).not.toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('limit=50');

    more.focus();
    expect(more).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('link', { name: /Cust 0050/ })).toBeInTheDocument();
    expect(screen.getAllByRole('link')).toHaveLength(100);
    expect(screen.getByRole('status', { name: '100 of 1,500 customers' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('cursor='))).toBe(true);
  });

  it('uses the total from the latest page, not the first page', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        const start = Number(url.searchParams.get('cursor') ?? '0');
        const offset = Number.isFinite(start) ? start : 0;
        return json({
          ...directoryPage(offset, 100),
          nextCursor: offset === 0 ? '50' : null,
          total: offset === 0 ? 101 : 102,
        });
      }),
    );
    renderCustomers();
    expect(await screen.findByRole('status', { name: '50 of 101 customers' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /load more/i }));
    expect(await screen.findByRole('status', { name: '100 of 102 customers' })).toBeInTheDocument();
  });

  it('shows a retry on the next page when that page fails, and keeps the rows', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        const start = Number(url.searchParams.get('cursor') ?? '0');
        if (start === 0) return json(directoryPage(0, 100));
        return json(
          { error: { code: 'internal', message: 'Something went wrong. Try again.' } },
          500,
        );
      }),
    );
    renderCustomers();
    const more = await screen.findByRole('button', { name: /load more/i });
    more.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert', {}, { timeout: 8000 })).toHaveTextContent(
      /could not be loaded/i,
    );
    expect(screen.getAllByRole('link')).toHaveLength(50);
    expect(screen.getByRole('link', { name: /Cust 0000/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Cust 0050/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/check your connection/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /load more/i })).toHaveFocus();
  }, 15_000);

  it('asks the server for a customer that is not on the first page', async () => {
    const user = userEvent.setup();
    const fetchMock = mockDirectory(1500);
    renderCustomers();
    await screen.findByRole('link', { name: /Cust 0000/ });

    await user.type(screen.getByLabelText('Find a customer'), 'Cust 1499');

    expect(
      await screen.findByRole('link', { name: /Cust 1499/ }, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Cust 0000/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some((call) => /[?&]q=Cust(?:\+|%20)1499/.test(String(call[0]))),
    ).toBe(true);
  });

  it('tells a bid-only account that customers are out of reach', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({ error: { code: 'forbidden', message: 'You do not have access to do that.' } }, 403),
      ),
    );
    renderCustomers();
    expect(await screen.findByRole('heading', { name: /do not have access/i })).toBeInTheDocument();
    expect(screen.queryByText(/check your connection/i)).not.toBeInTheDocument();
  });

  it('shows an empty directory without pretending a search missed', async () => {
    mockDirectory(0);
    renderCustomers();
    expect(await screen.findByRole('heading', { name: 'No customers yet' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Find a customer')).not.toBeInTheDocument();
    expect(screen.queryByText(/No customer matches/)).not.toBeInTheDocument();
  });

  it('says when the search matches nobody, which is not an empty directory', async () => {
    const user = userEvent.setup();
    mockDirectory(20);
    renderCustomers();
    await screen.findByLabelText('Find a customer');
    await user.type(screen.getByLabelText('Find a customer'), 'zzzz-none');
    expect(await screen.findByText(/No customer matches/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'No customers yet' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument();
  });
});
