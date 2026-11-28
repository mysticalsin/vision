import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '../../../test/helpers';
import PrivacyPage from './privacy';

const HEADER =
  'Export or erase everything Vision holds for an email address, for example after a request from a viewer.';

describe('privacy header', () => {
  it('names the page and leaves export and erase on the buttons', () => {
    renderRoutes([{ path: '/admin/privacy', element: <PrivacyPage /> }], ['/admin/privacy']);
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export data' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Erase data' })).toBeInTheDocument();
    expect(
      screen.getByText('The person who watched a screening, not a Mantu colleague.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(HEADER)).not.toBeInTheDocument();
  });
});
