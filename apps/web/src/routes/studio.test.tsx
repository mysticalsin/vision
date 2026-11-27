import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '../../test/helpers';
import StudioPage from './studio';

describe('studio hub', () => {
  it('shows landing pages and documents', async () => {
    renderRoutes(
      [
        { path: '/studio', Component: StudioPage },
        { path: '/studio/landings', element: <p>Landings</p> },
        { path: '/studio/documents', element: <p>Docs</p> },
      ],
      ['/studio'],
    );
    expect(await screen.findByRole('link', { name: 'Landing pages' })).toHaveAttribute(
      'href',
      '/studio/landings',
    );
    expect(screen.getByRole('link', { name: 'Documents' })).toHaveAttribute(
      'href',
      '/studio/documents',
    );
  });
});
