import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import AccessPage from '@/routes/admin/access';
import { formatUtcDateTime } from '@/lib/format';
import { json, renderRoutes, stubApi } from './helpers';

const at = Date.UTC(2026, 10, 19, 3, 0, 1);

describe('scope decision times', () => {
  it('shows the decision time as a UTC date, not a raw millisecond count', async () => {
    const user = userEvent.setup();
    stubApi({
      '/api/admin/access/decisions': () =>
        json({
          items: [
            {
              id: 'young',
              userId: '01STAFF',
              inputs: {},
              mappingVersion: 1,
              result: {},
              reason: 'kept-young',
              computedAt: at,
            },
          ],
        }),
    });
    renderRoutes(
      [{ path: '/admin/access', element: <AccessPage /> }],
      ['/admin/access?tab=decisions'],
    );
    await user.type(screen.getByRole('textbox', { name: 'User' }), '01STAFF');
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByText(formatUtcDateTime(at))).toBeVisible();
    expect(screen.getByText('kept-young')).toBeVisible();
    expect(screen.queryByText(String(at))).not.toBeInTheDocument();
  });
});
