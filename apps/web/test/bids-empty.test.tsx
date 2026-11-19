import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '@/router';
import { renderRoutes, signedInAs, stubApi } from './helpers';

describe('Bid Pipeline', () => {
  it('says bids will appear here, with no invented rows', async () => {
    stubApi(
      signedInAs({
        id: '01A',
        email: 'mia@mantu.com',
        name: 'Mia',
        role: 'member',
        sections: ['bid'],
      }),
    );
    renderRoutes(createRoutes, ['/bids']);
    expect(await screen.findByRole('heading', { name: 'Bid Pipeline' })).toBeInTheDocument();
    expect(screen.getByText('Bids will appear here')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
