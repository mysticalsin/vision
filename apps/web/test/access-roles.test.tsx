import { SECTIONS } from '@vision/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AccessPage from '@/routes/admin/access';
import { json, renderRoutes } from './helpers';

describe('role sections', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  it('drops win and loss when the sections are saved', async () => {
    const puts: { sections?: string[] }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        if (path === '/api/admin/access/roles' && (init?.method ?? 'GET') === 'GET') {
          return json({
            items: [
              {
                id: 'role_bid_manager',
                name: 'Bid manager',
                system: true,
                sections: ['bid', 'winloss', 'videos'],
              },
            ],
          });
        }
        if (path === '/api/admin/access/roles/role_bid_manager' && init?.method === 'PUT') {
          puts.push(JSON.parse(String(init.body)) as { sections?: string[] });
          return json({
            role: {
              id: 'role_bid_manager',
              name: 'Bid manager',
              system: true,
              sections: ['bid', 'videos'],
            },
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    const user = userEvent.setup();
    renderRoutes([{ path: '/admin/access', element: <AccessPage /> }], ['/admin/access?tab=roles']);
    await user.click(await screen.findByRole('button', { name: 'Sections' }));
    const save = screen.getByRole('button', { name: 'Save sections' });
    const form = save.closest('form');
    if (!form) throw new Error('sections form missing');
    const offered = within(form).getAllByRole('checkbox');
    expect(offered).toHaveLength(SECTIONS.filter((section) => section !== 'winloss').length);
    expect(within(form).queryByRole('checkbox', { name: 'Win and loss' })).not.toBeInTheDocument();
    await user.type(within(form).getByLabelText('Reason'), 'The page does not exist');
    await user.click(save);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]?.sections).toEqual(['bid', 'videos']);
    expect(puts[0]?.sections).not.toContain('winloss');
  });
});
