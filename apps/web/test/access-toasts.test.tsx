import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Toaster } from '@/components/ui/toast';
import AccessPage from '@/routes/admin/access';
import UsersPage from '@/routes/admin/users';
import { json, renderRoutes, stubApi } from './helpers';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const role = {
  id: 'role_plain',
  name: 'Plain',
  system: false,
  sections: ['videos'],
};

const staff = {
  id: '01STAFF',
  email: 'ada@mantu.com',
  name: 'Ada',
  role: 'admin' as const,
  roles: [{ id: 'role_admin', name: 'Admin' }],
  createdAt: 1,
  lastLoginAt: null,
  disabledAt: null,
};

describe('access save toasts', () => {
  it('shows Sections updated after saving a role', async () => {
    const user = userEvent.setup();
    stubApi({
      '/api/me': () =>
        json({
          user: {
            id: '01ME',
            email: 'ada@mantu.com',
            name: 'Ada',
            role: 'admin',
            sections: ['access.admin', 'platform.admin', 'videos'],
          },
        }),
      '/api/notifications': () => json({ items: [], nextCursor: null }),
      '/api/admin/access/roles': () => json({ items: [role] }),
      '/api/admin/access/roles/role_plain': () => json({ role }),
    });
    const view = renderRoutes(
      [
        {
          path: '/admin/access',
          element: (
            <>
              <Toaster />
              <AccessPage />
            </>
          ),
        },
      ],
      ['/admin/access?tab=roles'],
    );
    await screen.findByText('Plain');
    await user.click(screen.getByRole('button', { name: 'Sections' }));
    const form = screen.getByRole('button', { name: 'Save sections' }).closest('form');
    if (!form) throw new Error('missing section form');
    await user.type(within(form).getByRole('textbox', { name: 'Reason' }), 'Keep it');
    await user.click(screen.getByRole('button', { name: 'Save sections' }));
    expect(await screen.findByText('Sections updated')).toBeVisible();
    view.unmount();
  });

  it('shows Roles updated after saving a user', async () => {
    const user = userEvent.setup();
    stubApi({
      '/api/me': () =>
        json({
          user: {
            id: '01ME',
            email: 'mia@mantu.com',
            name: 'Mia',
            role: 'admin',
            sections: ['access.admin', 'platform.admin'],
          },
        }),
      '/api/notifications': () => json({ items: [], nextCursor: null }),
      '/api/admin/users': () => json({ items: [staff], nextCursor: null }),
      '/api/admin/access/roles': () =>
        json({ items: [{ id: 'role_admin', name: 'Admin', system: true, sections: ['videos'] }] }),
      '/api/admin/access/users/01STAFF/roles': () =>
        json({ userId: '01STAFF', roleIds: ['role_admin'] }),
    });
    const view = renderRoutes(
      [
        {
          path: '/admin/users',
          element: (
            <>
              <Toaster />
              <UsersPage />
            </>
          ),
        },
      ],
      ['/admin/users'],
    );
    const assign = await screen.findAllByRole('button', { name: 'Assign roles: Ada' });
    await user.click(assign[0]!);
    await user.type(screen.getByRole('textbox', { name: 'Reason' }), 'Keep it');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Roles updated')).toBeVisible();
    view.unmount();
  });
});
