import { screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { NotFoundPage } from '@/routes/not-found';
import { renderWithProviders } from './helpers';

describe('not found', () => {
  it('uses a level-1 heading when a gated route renders it', () => {
    const router = createMemoryRouter([{ path: '/', element: <NotFoundPage embedded /> }], {
      initialEntries: ['/'],
    });
    renderWithProviders(<RouterProvider router={router} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
  });
});
