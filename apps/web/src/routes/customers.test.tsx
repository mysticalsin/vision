import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, renderRoutes, stubApi } from '../../test/helpers';
import CustomersPage from './customers';

const GROUPED = 'Videos grouped by the customer they feature.';

describe('customers header', () => {
  it('names the page and leaves the count on each customer', async () => {
    stubApi({
      '/api/library/customers': () =>
        json({ items: [{ id: 'c1', name: 'Northwind', videoCount: 2 }] }),
    });
    renderRoutes([{ path: '/customers', element: <CustomersPage /> }], ['/customers']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Customers' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Northwind/ })).toBeInTheDocument();
    expect(screen.getByText('2 videos')).toBeInTheDocument();
    expect(screen.queryByText(GROUPED)).not.toBeInTheDocument();
  });
});
