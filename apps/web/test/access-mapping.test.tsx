import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import AccessPage from '@/routes/admin/access';
import { json, renderRoutes, stubApi } from './helpers';

const saved = {
  version: 1,
  directorGroup: 'directors',
  entries: [
    { kind: 'location', value: 'paris', region: 'emea' },
    { kind: 'team', value: 'directors', region: 'all' },
  ],
};

describe('region map table', () => {
  it('keeps the saved director group out of the table', async () => {
    stubApi({
      '/api/admin/access/mapping': () => json(saved),
    });
    renderRoutes([{ path: '/admin/access', element: <AccessPage /> }], ['/admin/access']);

    expect(await screen.findByDisplayValue('paris')).toBeVisible();
    expect(screen.getByLabelText('Director group')).toHaveValue('directors');
    expect(screen.getByLabelText('Region 1')).toHaveValue('emea');
    expect(screen.queryByLabelText('Region 2')).toBeNull();
    expect(screen.queryByDisplayValue('all')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses a team mapped to all in the table instead of calling the save empty', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      '/api/admin/access/mapping': () => json(saved),
    });
    renderRoutes([{ path: '/admin/access', element: <AccessPage /> }], ['/admin/access']);
    await screen.findByDisplayValue('paris');

    await user.click(screen.getByRole('button', { name: 'Add row' }));
    await user.selectOptions(screen.getByLabelText('Signal 2'), 'team');
    await user.type(screen.getByLabelText('Value 2'), 'exec');
    await user.type(screen.getByLabelText('Region 2'), 'all');
    await user.type(screen.getByLabelText('Reason'), 'Cover every region');

    expect(screen.getByRole('alert')).toHaveTextContent(
      'A team that covers every region goes in Director group, not in the table.',
    );
    expect(screen.queryByText(/needs at least one entry/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save mapping' })).toBeDisabled();
    expect(screen.getByLabelText('Value 2')).toHaveValue('exec');
    expect(screen.getByLabelText('Region 2')).toHaveValue('all');

    const puts = (
      fetchMock.mock.calls as unknown as [URL | RequestInfo, RequestInit | undefined][]
    ).filter((call) => call[1]?.method === 'PUT');
    expect(puts).toHaveLength(0);
  });
});
