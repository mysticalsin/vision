import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '@/router';
import { renderRoutes, signedInAs, stubApi } from './helpers';

const BID = [
  'bid',
  'bid.qualify',
  'bid.solution',
  'bid.pricing',
  'bid.drafting',
  'bid.reviews',
  'winloss',
  'knowledge',
] as const;

describe('top bar', () => {
  it('hides search from someone who cannot open the library', async () => {
    stubApi(
      signedInAs({
        id: '01A',
        email: 'mia@mantu.com',
        name: 'Mia',
        role: 'member',
        sections: BID,
        roles: [{ id: 'role_bid_manager', name: 'Bid manager' }],
      }),
    );
    renderRoutes(createRoutes, ['/']);
    expect(await screen.findByRole('heading', { name: 'Bid Pipeline' })).toBeInTheDocument();
    expect(screen.queryByRole('searchbox', { name: 'Search the library' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Search' })).not.toBeInTheDocument();
  });

  it('hides library search from someone who only holds Knowledge', async () => {
    stubApi(
      signedInAs({
        id: '01A',
        email: 'mia@mantu.com',
        name: 'Mia',
        role: 'member',
        sections: ['knowledge'],
        roles: [{ id: 'role_director', name: 'Director' }],
      }),
    );
    renderRoutes(createRoutes, ['/knowledge']);
    expect(await screen.findByRole('heading', { name: 'Knowledge' })).toBeInTheDocument();
    expect(screen.getByLabelText('Search')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox', { name: 'Search the library' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Search' })).not.toBeInTheDocument();
  });

  it('shows search to someone who holds videos', async () => {
    stubApi(
      signedInAs({
        id: '01A',
        email: 'mia@mantu.com',
        name: 'Mia',
        role: 'member',
        sections: ['videos', 'shares'],
        roles: [{ id: 'role_manager', name: 'Manager' }],
      }),
    );
    renderRoutes(createRoutes, ['/']);
    expect(
      await screen.findByRole('searchbox', { name: 'Search the library' }),
    ).toBeInTheDocument();
  });

  it('names the roles the person holds', async () => {
    stubApi(
      signedInAs({
        id: '01A',
        email: 'mia@mantu.com',
        name: 'Mia',
        role: 'member',
        sections: BID,
        roles: [{ id: 'role_bid_manager', name: 'Bid manager' }],
      }),
    );
    renderRoutes(createRoutes, ['/bids']);
    await userEvent.click(await screen.findByRole('button', { name: /Account menu/ }));
    expect(await screen.findByText('Bid manager')).toBeInTheDocument();
    expect(screen.queryByText('member')).not.toBeInTheDocument();
    expect(screen.queryByText('Member')).not.toBeInTheDocument();
  });
});
