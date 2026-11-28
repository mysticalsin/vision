import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ADMIN, json, renderRoutes, signedInAs, stubApi } from '../../../test/helpers';
import UsersPage from './users';

const HEADER = 'People who can sign in. Assign a role to decide what each person can open.';

describe('users header', () => {
  it('names the page and leaves role and sign-in to the table', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/users': () =>
        json({
          items: [
            {
              ...ADMIN,
              disabledAt: null,
              createdAt: 1,
              lastLoginAt: 1_700_000_000_000,
            },
          ],
          nextCursor: null,
        }),
      '/api/admin/access/roles': () => json({ items: [] }),
    });
    renderRoutes([{ path: '/admin/users', element: <UsersPage /> }], ['/admin/users']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Users' })).toBeInTheDocument();
    expect(await screen.findByRole('columnheader', { name: 'Role' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Last sign-in' })).toBeInTheDocument();
    expect(screen.queryByText(HEADER)).not.toBeInTheDocument();
  });
});
