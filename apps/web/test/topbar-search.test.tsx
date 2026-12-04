import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Topbar } from '@/components/shell/Topbar';
import { Sheet } from '@/components/ui/sheet';
import { json, renderRoutes, stubApi } from './helpers';

describe('library search box', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for videos and topics, not people', () => {
    stubApi({
      '/api/me': () => json({ error: { code: 'unauthenticated', message: 'Sign in' } }, 401),
      '/api/notifications': () => json({ items: [], nextCursor: null }),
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
    const box = screen.getByRole('searchbox', { name: 'Search videos and topics' });
    expect(box).toHaveAttribute('aria-label', box.getAttribute('placeholder'));
    const placeholder = box.getAttribute('placeholder');
    expect(placeholder ?? '').toMatch(/video/i);
    expect(placeholder ?? '').not.toMatch(/people/i);
  });
});
