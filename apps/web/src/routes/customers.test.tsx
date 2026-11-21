import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { json, renderRoutes } from '../../test/helpers';
import CustomersPage from './customers';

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

describe('customers directory', () => {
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
