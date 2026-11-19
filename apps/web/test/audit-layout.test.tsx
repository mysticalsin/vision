import { SECTIONS } from '@vision/core';
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createRoutes } from '@/router';
import { ADMIN, json, renderRoutes } from './helpers';

const ROW = {
  id: '01ARYZ6S41TSV4RRFFQ69G5FAV',
  actorType: 'user',
  actorId: '01B',
  actorName: 'Ada Lovelace',
  action: 'user.role_change',
  targetType: 'user',
  targetId: '01A',
  metadata: { from: 'admin', to: 'member' },
  createdAt: Date.UTC(2026, 10, 2, 9, 0),
};

describe('audit log', () => {
  it('lists entries without a page-wide minimum width', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input).split('?')[0] ?? '';
        if (path === '/api/me') {
          return json({ user: { ...ADMIN, sections: [...SECTIONS] } });
        }
        if (path === '/api/notifications') return json({ items: [], nextCursor: null });
        if (path === '/api/admin/users') return json({ items: [], nextCursor: null });
        if (path === '/api/admin/audit') return json({ items: [ROW], nextCursor: null });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    const view = renderRoutes(createRoutes, ['/admin/audit']);
    expect(await screen.findByRole('list', { name: 'Audit entries' })).toBeInTheDocument();
    expect(screen.getAllByText('Ada Lovelace').length).toBeGreaterThan(0);
    expect(view.container.querySelector('[class*="min-w-[56rem]"]')).toBeNull();
  });
});
