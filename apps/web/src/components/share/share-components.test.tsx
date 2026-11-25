import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { describeExpiry, ExpiryPicker, expiryProblem, type ExpiryChoice } from './ExpiryPicker';
import { NamedCustomerAlert } from './NamedCustomerAlert';
import { RecipientInput } from './RecipientInput';

function Recipients({ max }: { max?: number }) {
  const [value, setValue] = useState<string[]>([]);
  return <RecipientInput value={value} onChange={setValue} {...(max ? { max } : {})} />;
}

const field = () => screen.getByLabelText('Add recipients');

describe('RecipientInput', () => {
  it('turns typed addresses into chips, lower-cased and without duplicates', async () => {
    const user = userEvent.setup();
    render(<Recipients />);
    await user.type(field(), 'Jane@Client.com{Enter}');
    await user.type(field(), 'jane@client.com{Enter}');
    await user.type(field(), 'bob@client.com,');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'jane@client.com',
      'bob@client.com',
    ]);
  });

  it('adds every valid address of a pasted list and keeps the invalid ones to fix', async () => {
    const user = userEvent.setup();
    render(<Recipients />);
    await user.click(field());
    await user.paste('a@x.com, b@x.com\nc@x.com nope');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(field()).toHaveValue('nope');
    expect(screen.getByRole('alert')).toHaveTextContent('“nope” is not an email address');
  });

  it('never submits the form around it: Enter only confirms a chip', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Recipients />
        <button type="submit">Create</button>
      </form>,
    );
    await user.type(field(), 'a@x.com{Enter}');
    await user.keyboard('{Enter}{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('adds the addresses of an Outlook-style paste and drops the display names', async () => {
    const user = userEvent.setup();
    render(<Recipients />);
    await user.click(field());
    await user.paste('Jane Doe <jane@x.com>; Bob Ray <bob@x.com>');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'jane@x.com',
      'bob@x.com',
    ]);
    expect(field()).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('has no alert until a recipient is refused', () => {
    render(<Recipients />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('drops the limit message once a chip is removed and there is room again', async () => {
    const user = userEvent.setup();
    render(<Recipients max={2} />);
    await user.click(field());
    await user.paste('a@x.com b@x.com c@x.com');
    expect(screen.getByRole('alert')).toHaveTextContent('up to 2 recipients');
    await user.click(screen.getByRole('button', { name: 'Remove a@x.com' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await user.click(field());
    await user.keyboard('{Backspace}');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('keeps an invalid-address message when a different chip is removed', async () => {
    const user = userEvent.setup();
    render(<Recipients />);
    await user.type(field(), 'a@x.com{Enter}');
    await user.type(field(), 'nope{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('“nope” is not an email address');
    await user.click(screen.getByRole('button', { name: 'Remove a@x.com' }));
    expect(screen.getByRole('alert')).toHaveTextContent('“nope” is not an email address');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('stops at the maximum with a message', async () => {
    const user = userEvent.setup();
    render(<Recipients max={2} />);
    await user.click(field());
    await user.paste('a@x.com b@x.com c@x.com');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('alert')).toHaveTextContent('up to 2 recipients');
  });

  it('removes a chip with its button and the last one with Backspace', async () => {
    const user = userEvent.setup();
    render(<Recipients />);
    await user.type(field(), 'a@x.com{Enter}b@x.com{Enter}c@x.com{Enter}');
    await user.click(screen.getByRole('button', { name: 'Remove a@x.com' }));
    await user.click(field());
    await user.keyboard('{Backspace}');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['b@x.com']);
  });
});

describe('ExpiryPicker', () => {
  const NOW = new Date(2026, 10, 4, 12).getTime();

  function Picker({ start }: { start: ExpiryChoice }) {
    const [value, setValue] = useState(start);
    return <ExpiryPicker value={value} onChange={setValue} />;
  }

  it('offers the five choices and warns about lifetime links only for Never', async () => {
    const user = userEvent.setup();
    render(<Picker start={{ kind: 'days', days: 7 }} />);
    expect(screen.getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual([
      '7',
      '15',
      '30',
      'date',
      'never',
    ]);
    expect(screen.queryByText(/Lifetime links/)).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Never' }));
    expect(screen.getByText(/Lifetime links stay valid until revoked/)).toBeVisible();
    await user.click(screen.getByRole('radio', { name: 'Custom date' }));
    expect(screen.getByLabelText('Expiry date')).toHaveAttribute('min');
  });

  it('judges a custom date', () => {
    expect(expiryProblem({ kind: 'date', value: '' }, NOW)).toMatch(/Choose the last day/);
    expect(expiryProblem({ kind: 'date', value: '2026-11-04' }, NOW)).toMatch(
      /Choose a date between/,
    );
    expect(expiryProblem({ kind: 'date', value: '2026-11-05' }, NOW)).toBeNull();
    expect(expiryProblem({ kind: 'never' }, NOW)).toBeNull();
    expect(describeExpiry({ kind: 'never' }, NOW)).toBe('Never expires');
    expect(describeExpiry({ kind: 'days', days: 7 }, NOW)).toBe('Expires 11 Nov 2026');
  });

  it('shows the resolved UTC expiry and refuses a day that would roll into the next month', () => {
    expect(expiryProblem({ kind: 'date', value: '2026-11-31' }, NOW)).not.toBeNull();
    expect(describeExpiry({ kind: 'date', value: '2026-11-31' }, NOW)).toBe(
      'Choose an expiry date',
    );
    expect(describeExpiry({ kind: 'date', value: '2026-02-31' }, NOW)).toBe(
      'Choose an expiry date',
    );
    expect(describeExpiry({ kind: 'date', value: '2026-12-01' }, NOW)).toBe(
      'Expires 1 Dec 2026, 23:59:59 UTC',
    );
  });
});

describe('NamedCustomerAlert', () => {
  it('keeps Confirm off until the sender ticks the box, then confirms', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <NamedCustomerAlert
        open
        pending={false}
        groups={[{ videoId: 'v1', customers: ['ACME Logistics', 'Globex'] }]}
        titleOf={() => 'Invoice matching'}
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'This screening names customers' })).toBeVisible();
    expect(screen.getByText('Invoice matching')).toBeVisible();
    expect(screen.getByText('ACME Logistics')).toBeVisible();
    expect(screen.getByText('Globex')).toBeVisible();
    const confirm = screen.getByRole('button', { name: 'Confirm and create' });
    expect(confirm).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /allowed to show these customers/ }));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
