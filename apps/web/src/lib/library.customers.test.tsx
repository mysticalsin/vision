import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { json, renderWithProviders } from '../../test/helpers';
import { useCustomers } from './library';

function Probe() {
  const customers = useCustomers();
  if (!customers.data) return <p>Loading</p>;
  return <p>count:{customers.data.length}</p>;
}

describe('useCustomers', () => {
  it('follows the cursor until every customer is loaded', async () => {
    const pages = [
      {
        items: [{ id: 'c0', name: 'Aaa', videoCount: 1 }],
        nextCursor: 'next',
        total: 2,
      },
      {
        items: [{ id: 'c1', name: 'Zzz', videoCount: 1 }],
        nextCursor: null,
        total: 2,
      },
    ];
    const seen: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        seen.push(url);
        const page = url.includes('cursor=') ? pages[1] : pages[0];
        return json(page);
      }),
    );
    renderWithProviders(<Probe />);
    expect(await screen.findByText('count:2')).toBeInTheDocument();
    expect(seen.some((url) => url.includes('cursor=next'))).toBe(true);
    expect(seen[0]).toContain('limit=');
  });
});
