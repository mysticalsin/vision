import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { json, renderRoutes, renderWithProviders } from '../../../../test/helpers';
import AccessPage from '@/routes/admin/access';
import { placeFocus } from '@/components/admin/list-focus';
import { CustomersTab } from './CustomersTab';
import { DomainsTab } from './DomainsTab';
import { IgnoredTab } from './IgnoredTab';
import { TaxonomyTab } from './TaxonomyTab';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

describe('placeFocus', () => {
  it('asks the browser to show the focus ring', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    const spy = vi.spyOn(button, 'focus');
    placeFocus(button);
    expect(spy).toHaveBeenCalledWith({ focusVisible: true });
    expect(button).toHaveFocus();
    button.remove();
  });
});

const NORTH = 'North Focus';
const WEST = 'West Focus';
const EAST = 'East Focus';

type Row = { id: string };

function installList(
  path: string,
  rows: Row[],
  body: (rows: Row[]) => unknown,
  deleted: (id: string) => unknown = () => ({}),
  keep = false,
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input).split('?')[0] ?? '';
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url === path) return json(body(rows));
      if (method === 'GET' && url === '/api/admin/users') {
        return json({ items: [], nextCursor: null });
      }
      if (method === 'DELETE' && url.startsWith(`${path}/`)) {
        const id = decodeURIComponent(url.slice(path.length + 1));
        if (!keep) {
          const index = rows.findIndex((row) => row.id === id);
          if (index >= 0) rows.splice(index, 1);
        }
        return json(deleted(id));
      }
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    }),
  );
}

async function confirm(
  user: ReturnType<typeof userEvent.setup>,
  trigger: HTMLElement,
  confirmLabel: string,
  fill?: (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => Promise<void>,
) {
  await user.click(trigger);
  const dialog = await screen.findByRole('dialog');
  if (fill) await fill(user, dialog);
  await user.click(within(dialog).getByRole('button', { name: confirmLabel }));
}

async function expectFocus(target: () => HTMLElement) {
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(target());
  });
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

describe('customers delete focus', () => {
  function render(names: string[]) {
    const rows = names.map((name) => ({
      id: name,
      name,
      aliases: [] as string[],
      videoCount: 0,
    }));
    installList('/api/admin/customers', rows, (items) => ({ items }));
    renderWithProviders(<CustomersTab />);
  }

  it('moves focus to the next row from the middle', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    await confirm(
      user,
      await screen.findByRole('button', { name: `Delete ${WEST}` }),
      'Delete customer',
    );
    await expectFocus(() => button(`Delete ${EAST}`));
  });

  it('moves focus to the previous row from the last', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    await confirm(
      user,
      await screen.findByRole('button', { name: `Delete ${EAST}` }),
      'Delete customer',
    );
    await expectFocus(() => button(`Delete ${WEST}`));
  });

  it('moves focus to the add button when it was the only row', async () => {
    const user = userEvent.setup();
    render([NORTH]);
    await confirm(
      user,
      await screen.findByRole('button', { name: `Delete ${NORTH}` }),
      'Delete customer',
    );
    await expectFocus(() => button('Add customer'));
  });

  it('returns focus to the trigger on cancel', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    const trigger = await screen.findByRole('button', { name: `Delete ${WEST}` });
    await user.click(trigger);
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await expectFocus(() => trigger);
  });

  it('returns focus to the trigger on escape', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    const trigger = await screen.findByRole('button', { name: `Delete ${WEST}` });
    await user.click(trigger);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await expectFocus(() => trigger);
  });
});

describe('service line delete focus', () => {
  function render(
    names: string[],
    deleted: (id: string) => unknown = () => ({ deactivated: false }),
    keep = false,
  ) {
    const rows = names.map((name, position) => ({
      id: name,
      kind: 'service_line' as const,
      name,
      slug: name,
      position,
      active: true,
    }));
    installList('/api/admin/taxonomy/service_line', rows, (items) => ({ items }), deleted, keep);
    renderWithProviders(
      <TaxonomyTab
        kind="service_line"
        noun="service line"
        plural="service lines"
        intro="The practice a video belongs to."
      />,
    );
  }

  it('moves focus to the next row from the middle', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    await confirm(
      user,
      await screen.findByRole('button', { name: `Remove ${WEST}` }),
      'Remove service line',
    );
    await expectFocus(() => button(`Remove ${EAST}`));
  });

  it('moves focus to the previous row from the last', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    await confirm(
      user,
      await screen.findByRole('button', { name: `Remove ${EAST}` }),
      'Remove service line',
    );
    await expectFocus(() => button(`Remove ${WEST}`));
  });

  it('moves focus to the heading when it was the only row', async () => {
    const user = userEvent.setup();
    render([NORTH]);
    await confirm(
      user,
      await screen.findByRole('button', { name: `Remove ${NORTH}` }),
      'Remove service line',
    );
    await expectFocus(() => screen.getByRole('heading', { name: 'Service lines' }));
  });

  it('returns to the trigger when the row stays inactive', async () => {
    const user = userEvent.setup();
    render([NORTH], () => ({ id: NORTH, deactivated: true }), true);
    const trigger = await screen.findByRole('button', { name: `Remove ${NORTH}` });
    await confirm(user, trigger, 'Remove service line');
    await expectFocus(() => button(`Remove ${NORTH}`));
  });

  it('returns focus to the trigger on cancel', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST]);
    const trigger = await screen.findByRole('button', { name: `Remove ${NORTH}` });
    await user.click(trigger);
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await expectFocus(() => trigger);
  });

  it('returns focus to the trigger on escape', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST]);
    const trigger = await screen.findByRole('button', { name: `Remove ${NORTH}` });
    await user.click(trigger);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await expectFocus(() => trigger);
  });
});

describe('not a customer delete focus', () => {
  function render(names: string[]) {
    const rows = names.map((name) => ({ id: name, name, reason: null, createdAt: 1 }));
    installList('/api/admin/ignored-orgs', rows, (items) => ({ items }));
    renderWithProviders(<IgnoredTab />);
  }

  it('moves focus to the next row from the middle', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    await confirm(
      user,
      await screen.findByRole('button', { name: `Remove ${WEST} from the list` }),
      'Remove from list',
    );
    await expectFocus(() => button(`Remove ${EAST} from the list`));
  });

  it('moves focus to the previous row from the last', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    await confirm(
      user,
      await screen.findByRole('button', { name: `Remove ${EAST} from the list` }),
      'Remove from list',
    );
    await expectFocus(() => button(`Remove ${WEST} from the list`));
  });

  it('moves focus to the heading when it was the only row', async () => {
    const user = userEvent.setup();
    render([NORTH]);
    await confirm(
      user,
      await screen.findByRole('button', { name: `Remove ${NORTH} from the list` }),
      'Remove from list',
    );
    await expectFocus(() => screen.getByRole('heading', { name: 'Not a customer' }));
  });

  it('returns focus to the trigger on cancel', async () => {
    const user = userEvent.setup();
    render([NORTH]);
    const trigger = await screen.findByRole('button', { name: `Remove ${NORTH} from the list` });
    await user.click(trigger);
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await expectFocus(() => trigger);
  });

  it('returns focus to the trigger on escape', async () => {
    const user = userEvent.setup();
    render([NORTH]);
    const trigger = await screen.findByRole('button', { name: `Remove ${NORTH} from the list` });
    await user.click(trigger);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await expectFocus(() => trigger);
  });
});

describe('sign-in domain delete focus', () => {
  function render(domains: string[]) {
    const rows = domains.map((domain) => ({ id: domain, domain, createdAt: 1 }));
    installList('/api/admin/allowed-domains', rows, (items) => ({
      items: items.map((row) => ({ domain: row.id, createdAt: 1 })),
    }));
    renderWithProviders(<DomainsTab />);
  }

  it('moves focus to the next row from the middle', async () => {
    const user = userEvent.setup();
    render(['north.example', 'west.example', 'east.example']);
    await confirm(
      user,
      await screen.findByRole('button', { name: 'Remove west.example' }),
      'Remove domain',
    );
    await expectFocus(() => button('Remove east.example'));
  });

  it('moves focus to the previous row from the last', async () => {
    const user = userEvent.setup();
    render(['north.example', 'west.example', 'east.example']);
    await confirm(
      user,
      await screen.findByRole('button', { name: 'Remove east.example' }),
      'Remove domain',
    );
    await expectFocus(() => button('Remove west.example'));
  });

  it('moves focus to the heading when it was the only row', async () => {
    const user = userEvent.setup();
    render(['north.example']);
    await confirm(
      user,
      await screen.findByRole('button', { name: 'Remove north.example' }),
      'Remove domain',
    );
    await expectFocus(() => screen.getByRole('heading', { name: 'Sign-in domains' }));
  });

  it('returns focus to the trigger on cancel', async () => {
    const user = userEvent.setup();
    render(['north.example', 'west.example']);
    const trigger = await screen.findByRole('button', { name: 'Remove north.example' });
    await user.click(trigger);
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await expectFocus(() => trigger);
  });

  it('returns focus to the trigger on escape', async () => {
    const user = userEvent.setup();
    render(['north.example', 'west.example']);
    const trigger = await screen.findByRole('button', { name: 'Remove north.example' });
    await user.click(trigger);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await expectFocus(() => trigger);
  });
});

describe('roles delete focus', () => {
  function render(names: string[]) {
    const rows = names.map((name) => ({
      id: name,
      name,
      system: false,
      sections: ['videos'] as const,
    }));
    installList('/api/admin/access/roles', rows, (items) => ({ items }));
    renderRoutes([{ path: '/admin/access', element: <AccessPage /> }], ['/admin/access?tab=roles']);
  }

  function deleteButton(name: string) {
    const item = screen.getByText(name).closest('li');
    if (!item) throw new Error(`missing ${name}`);
    return within(item).getByRole('button', { name: 'Delete' });
  }

  async function fillReason(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
    await user.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Retired');
  }

  it('moves focus to the next row from the middle', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    await confirm(user, await waitFor(() => deleteButton(WEST)), 'Delete', fillReason);
    await expectFocus(() => deleteButton(EAST));
  });

  it('moves focus to the previous row from the last', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST, EAST]);
    await confirm(user, await waitFor(() => deleteButton(EAST)), 'Delete', fillReason);
    await expectFocus(() => deleteButton(WEST));
  });

  it('moves focus to the add button when it was the only row', async () => {
    const user = userEvent.setup();
    render([NORTH]);
    await confirm(user, await waitFor(() => deleteButton(NORTH)), 'Delete', fillReason);
    await expectFocus(() => button('Create role'));
  });

  it('returns focus to the trigger on cancel', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST]);
    const trigger = await waitFor(() => deleteButton(WEST));
    await user.click(trigger);
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await expectFocus(() => trigger);
  });

  it('returns focus to the trigger on escape', async () => {
    const user = userEvent.setup();
    render([NORTH, WEST]);
    const trigger = await waitFor(() => deleteButton(NORTH));
    await user.click(trigger);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await expectFocus(() => trigger);
  });
});
