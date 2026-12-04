import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import AccessPage from '@/routes/admin/access';
import { createRoutes } from '@/router';
import { MEMBER, json, renderRoutes, signedInAs, stubApi } from './helpers';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

describe('knowledge section in the Roles UI', () => {
  it('lists exactly one Knowledge section', async () => {
    const user = userEvent.setup();
    stubApi({
      '/api/me': () =>
        json({
          user: {
            id: '01ME',
            email: 'ada@mantu.com',
            name: 'Ada',
            role: 'admin',
            sections: ['access.admin'],
          },
        }),
      '/api/notifications': () => json({ items: [], nextCursor: null }),
      '/api/admin/access/roles': () =>
        json({
          items: [{ id: 'role_plain', name: 'Plain', system: false, sections: ['videos'] }],
        }),
    });
    renderRoutes([{ path: '/admin/access', element: <AccessPage /> }], ['/admin/access?tab=roles']);
    await screen.findByText('Plain');
    await user.click(screen.getByRole('button', { name: 'Sections' }));
    expect(screen.getAllByText(/^Knowledge/).map((node) => node.textContent)).toEqual([
      'Knowledge',
    ]);
  });
});

describe('knowledge route guard', () => {
  it('blocks a user who does not hold the knowledge section', async () => {
    stubApi({
      ...signedInAs(MEMBER),
      '/api/admin/knowledge/items': () => json({ items: [] }),
    });
    renderRoutes(createRoutes, ['/knowledge']);
    expect(await screen.findByRole('heading', { name: 'This section exists' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Knowledge' })).not.toBeInTheDocument();
  });

  it('lets a user who holds the knowledge section in', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['knowledge'] }),
      '/api/admin/knowledge/items': () => json({ items: [] }),
    });
    renderRoutes(createRoutes, ['/knowledge']);
    expect(await screen.findByRole('heading', { name: 'Knowledge' })).toBeInTheDocument();
  });
});
