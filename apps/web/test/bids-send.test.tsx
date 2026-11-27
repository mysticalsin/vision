import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '@/router';
import { MEMBER, json, renderRoutes, signedInAs, stubApi } from './helpers';

const BID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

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
      id: 'buyer',
      label: 'Buyer',
      status: 'filled' as const,
      value: 'TEST Harbour',
      reason: null,
      ownerSection: 'bid.qualify',
      rule: 'cite',
      citation: { type: 'rfp' as const, start: 0, end: 4, span: 'TEST' },
    },
  ],
  coverage: { filled: 1, total: 1 },
};

describe('bid send screen', () => {
  it('shows Sent or a refusal, and neither line keeps an address', async () => {
    const user = userEvent.setup();
    let sends = 0;
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid'] }),
      [`/api/bids/${BID}`]: () => json(draft),
      [`/api/bids/${BID}/send/preview`]: () =>
        json({
          confirmation: 'confirm-1',
          recipients: ['buyer@test.invalid'],
          subject: 'Bid: TEST harbour bid',
          text: 'TEST harbour bid\n\nBuyer\nTEST Harbour',
          documentHash: 'abc',
        }),
      [`/api/bids/${BID}/send`]: () => {
        sends += 1;
        if (sends === 1) return json({ sent: ['test.invalid'] });
        return json(
          { error: { code: 'conflict', message: 'That confirmation was not accepted' } },
          409,
        );
      },
    });
    renderRoutes(createRoutes, [`/bids/${BID}`]);
    const region = () => within(screen.getByTestId('bid-send'));
    await user.type(await screen.findByLabelText('Recipients'), 'buyer@test.invalid');
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await user.click(await screen.findByRole('button', { name: 'Send this' }));
    expect(await region().findByRole('status')).toHaveTextContent(/^Sent$/);
    expect(region().queryByRole('alert')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send this' }));
    expect(await region().findByRole('alert')).toHaveTextContent(
      'That confirmation was not accepted',
    );
    expect(region().queryByRole('status')).not.toBeInTheDocument();
    expect(region().getByRole('alert')).not.toHaveTextContent('@');
    expect(region().getByRole('alert')).not.toHaveTextContent('SQLITE');
  });
});
