import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoPicker } from '@/components/share/VideoPicker';
import { Topbar } from '@/components/shell/Topbar';
import { Sheet } from '@/components/ui/sheet';
import SearchPage from '@/routes/search';
import { json, renderRoutes, renderWithProviders, stubApi } from './helpers';

const SCOPE = 'Search videos and topics';

describe('search scope', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses one phrase in the top bar, the search page and the video picker', async () => {
    stubApi({
      '/api/me': () => json({ error: { code: 'unauthenticated', message: 'Sign in' } }, 401),
      '/api/notifications': () => json({ items: [], nextCursor: null }),
      '/api/library': () => json({ items: [], nextCursor: null }),
      '/api/search': () => json({ items: [] }),
    });
    renderRoutes(
      [
        {
          path: '/',
          element: (
            <Sheet>
              <Topbar />
            </Sheet>
          ),
        },
      ],
      ['/'],
    );
    expect(screen.getByRole('searchbox', { name: 'Search the library' })).toHaveAttribute(
      'placeholder',
      SCOPE,
    );
    cleanup();

    renderRoutes([{ path: '/search', element: <SearchPage /> }], ['/search']);
    expect(await screen.findByText(SCOPE)).toBeInTheDocument();
    cleanup();

    renderWithProviders(<VideoPicker selected={[]} onAdd={() => undefined} />);
    expect(screen.getByRole('searchbox', { name: 'Search the library' })).toHaveAttribute(
      'placeholder',
      SCOPE,
    );
  });
});
