import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, renderRoutes, stubApi } from '../../../test/helpers';
import SettingsPage from './settings';

const TAB_LIST =
  'Service lines, customers, screening rooms, integrations, privacy, and the AI provider.';

describe('settings header', () => {
  it('names the page and leaves the tabs to list themselves', async () => {
    stubApi({
      '/api/admin/taxonomy/service_line': () => json({ items: [] }),
    });
    renderRoutes([{ path: '/admin/settings', element: <SettingsPage /> }], ['/admin/settings']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Service lines' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Offers' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Not a customer' })).toBeInTheDocument();
    expect(screen.queryByText(TAB_LIST)).not.toBeInTheDocument();
  });
});
