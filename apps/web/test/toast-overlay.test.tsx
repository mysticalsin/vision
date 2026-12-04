import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Toaster, toast } from '@/components/ui/toast';
import { renderWithProviders } from './helpers';

function Page() {
  return (
    <main>
      <h1>Library</h1>
      <Toaster />
      <button
        type="button"
        onClick={() => toast.success({ title: 'Added to reel', description: 'Story' })}
      >
        Add to reel
      </button>
    </main>
  );
}

describe('toast overlay', () => {
  it('portals a fixed live region so a toast is not in the page flow', async () => {
    const user = userEvent.setup();
    renderWithProviders(<Page />);
    const heading = screen.getByRole('heading', { name: 'Library' });
    await user.click(screen.getByRole('button', { name: 'Add to reel' }));

    const region = screen.getByRole('region', { name: /^Notifications/ });
    expect(region.closest('main')).toBeNull();
    expect(document.body.contains(region)).toBe(true);
    const viewport = region.querySelector('ol');
    expect(viewport).not.toBeNull();
    expect(viewport?.className).toContain('fixed');
    expect(viewport).toHaveAttribute('aria-live', 'polite');
    expect(heading.closest('main')?.contains(region)).toBe(false);
    expect(region).toHaveTextContent('Added to reel');
  });
});
