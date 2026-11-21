import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { json, renderWithProviders } from '../../../../test/helpers';
import { CustomersTab } from './CustomersTab';
import { TaxonomyTab } from './TaxonomyTab';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const NORTH = 'North Focus';
const WEST = 'West Focus';
const EAST = 'East Focus';

type Row = { id: string; name: string };

function installCustomers(rows: Row[]) {
  const live = [...rows];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input).split('?')[0] ?? '';
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url === '/api/admin/customers') return json({ items: live });
      if (method === 'DELETE' && url.startsWith('/api/admin/customers/')) {
        const id = decodeURIComponent(url.slice('/api/admin/customers/'.length));
        const index = live.findIndex((row) => row.id === id);
        if (index >= 0) live.splice(index, 1);
        return json({});
      }
      if (method === 'POST' && url === '/api/admin/customers') return json({ id: 'new', name: 'x' });
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    }),
  );
}

function installUseCases(rows: Row[]) {
  const live = rows.map((row, position) => ({
    id: row.id,
    kind: 'use_case' as const,
    name: row.name,
    slug: row.name,
    position,
    active: true,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input).split('?')[0] ?? '';
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url === '/api/admin/taxonomy/use_case') return json({ items: live });
      if (method === 'DELETE' && url.startsWith('/api/admin/taxonomy/use_case/')) {
        const id = decodeURIComponent(url.slice('/api/admin/taxonomy/use_case/'.length));
        const index = live.findIndex((row) => row.id === id);
        if (index >= 0) live.splice(index, 1);
        return json({ deactivated: false });
      }
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    }),
  );
}

async function expectFocus(target: () => HTMLElement) {
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(target());
  });
}

describe('add customer dialog focus', () => {
  it('returns focus to Add customer on Escape', async () => {
    const user = userEvent.setup();
    installCustomers([]);
    renderWithProviders(<CustomersTab />);
    const opener = await screen.findByRole('button', { name: 'Add customer' });
    await user.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Add a customer' });
    expect(dialog).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await expectFocus(() => opener);
  });

  it('returns focus to Add customer on Cancel', async () => {
    const user = userEvent.setup();
    installCustomers([]);
    renderWithProviders(<CustomersTab />);
    const opener = await screen.findByRole('button', { name: 'Add customer' });
    await user.click(opener);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await expectFocus(() => opener);
  });

  it('keeps Tab inside the dialog', async () => {
    const user = userEvent.setup();
    installCustomers([]);
    renderWithProviders(<CustomersTab />);
    await user.click(await screen.findByRole('button', { name: 'Add customer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a customer' });
    for (let step = 0; step < 12; step += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });
});

describe('use case delete focus', () => {
  function render(names: string[]) {
    installUseCases(names.map((name) => ({ id: name, name })));
    renderWithProviders(
      <TaxonomyTab
        kind="use_case"
        noun="use case"
        plural="use cases"
        intro="What a video shows being done."
      />,
    );
  }

  it('moves focus to the next row from the middle', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    const trigger = await screen.findByRole('button', { name: `Remove ${WEST}` });
    await user.click(trigger);
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove use case' }),
    );
    await expectFocus(() => screen.getByRole('button', { name: `Remove ${EAST}` }));
  });

  it('moves focus to the new use case field when it was the only row', async () => {
    const user = userEvent.setup();
    render([NORTH]);
    await user.click(await screen.findByRole('button', { name: `Remove ${NORTH}` }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove use case' }),
    );
    await expectFocus(() => screen.getByLabelText('New use case'));
  });

  it('returns focus to the trigger on Escape', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST]);
    const trigger = await screen.findByRole('button', { name: `Remove ${WEST}` });
    await user.click(trigger);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await expectFocus(() => trigger);
  });
});