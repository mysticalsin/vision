import { SECTIONS } from '@vision/core';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createRoutes } from '@/router';
import { ADMIN, json, renderRoutes } from './helpers';

describe('mapping errors', () => {
  it('shows a repeated signal next to that row and leaves the version', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/me') return json({ user: { ...ADMIN, sections: [...SECTIONS] } });
        if (path === '/api/notifications') return json({ items: [], nextCursor: null });
        if (path === '/api/admin/access/mapping' && method === 'PUT') {
          return json(
            {
              error: {
                code: 'validation',
                message: 'Invalid request body',
                details: {
                  issues: [{ path: 'entries.1.value', message: 'Already in the mapping' }],
                },
              },
            },
            400,
          );
        }
        if (path === '/api/admin/access/mapping') {
          return json({
            version: 3,
            directorGroup: '',
            entries: [
              { kind: 'team', value: 'sales', region: 'emea' },
              { kind: 'team', value: 'sales', region: 'americas' },
            ],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes(createRoutes, ['/admin/access']);
    expect(await screen.findByText('Version 3')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'Reason' }), 'Offices were confirmed');
    await userEvent.click(screen.getByRole('button', { name: 'Save mapping' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Already in the mapping');
    expect(alert.compareDocumentPosition(screen.getByLabelText('Value 2'))).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    );
    expect(screen.getByText('Version 3')).toBeInTheDocument();
    expect(screen.queryByText('Invalid request body')).not.toBeInTheDocument();
  });
});
