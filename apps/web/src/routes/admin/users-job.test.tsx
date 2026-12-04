import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { json, renderRoutes, signedInAs, stubApi, ADMIN } from '../../../test/helpers';
import UsersPage from './users';

const person = {
  id: '01PERSON000000000000000000',
  email: 'nia@mantu.com',
  name: 'Nia Lane',
  role: 'member' as const,
  roles: [] as { id: string; name: string }[],
  jobTitle: null as string | null,
  createdAt: 1,
  lastLoginAt: null,
  disabledAt: null,
};

describe('users job title and roles', () => {
  it('saves the job title and the roles together', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      ...signedInAs({ ...ADMIN, sections: ['platform.admin', 'access.admin'] }),
      '/api/admin/users': () => json({ items: [person], nextCursor: null }),
      '/api/admin/access/roles': () =>
        json({
          items: [
            { id: 'role_manager', name: 'Manager', system: true, sections: ['videos', 'shares'] },
            { id: 'role_bid_manager', name: 'Bid manager', system: true, sections: ['bid'] },
          ],
        }),
    });
    renderRoutes([{ path: '/admin/users', element: <UsersPage /> }], ['/admin/users']);
    const [assign] = await screen.findAllByRole('button', { name: 'Assign roles: Nia Lane' });
    if (!assign) throw new Error('missing assign button');
    await user.click(assign);
    await user.type(screen.getByLabelText('Job title'), 'Producer');
    await user.click(screen.getByRole('checkbox', { name: 'Bid manager' }));
    await user.type(screen.getByLabelText('Reason'), 'Set the desk');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const sent = fetchMock.mock.calls.find((call) => {
      const init = (call as unknown as readonly [unknown, RequestInit | undefined])[1];
      return init?.method === 'PUT';
    });
    expect(sent).toBeTruthy();
    const body = JSON.parse(
      String((sent as unknown as readonly [unknown, RequestInit])[1].body),
    ) as {
      jobTitle: string;
      roleIds: string[];
    };
    expect(body.jobTitle).toBe('Producer');
    expect(body.roleIds).toContain('role_bid_manager');
  });
});
