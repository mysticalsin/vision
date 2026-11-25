import { useState } from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { Toaster, toast } from '@/components/ui/toast';
import { renderWithProviders } from './helpers';

/** The shell puts the reel beside the toaster, not around it. */
function Page() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <section
        aria-label="Reel"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) setOpen(false);
        }}
      >
        <button type="button">Reel</button>
        <p>{open ? 'Reel open' : 'Reel closed'}</p>
      </section>
      <Toaster />
      <button type="button" onClick={() => toast.success({ title: 'Added to reel' })}>
        Add to reel
      </button>
    </>
  );
}

function toastNode(): HTMLElement {
  const node = document.querySelector('.vx-toast');
  if (!(node instanceof HTMLElement)) throw new Error('missing toast');
  return node;
}

afterEach(async () => {
  const user = userEvent.setup();
  const node = document.querySelector('.vx-toast');
  if (node instanceof HTMLElement) {
    node.focus();
    await user.keyboard('{Escape}');
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
});

describe('toast escape', () => {
  it('leaves the toast when Escape closes the reel', async () => {
    const user = userEvent.setup();
    renderWithProviders(<Page />);
    await user.click(screen.getByRole('button', { name: 'Add to reel' }));
    expect(await screen.findByText('Added to reel')).toBeVisible();
    screen.getByRole('button', { name: 'Reel' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.getByText('Reel closed')).toBeVisible();
    expect(screen.getByText('Added to reel')).toBeVisible();
  });

  it('closes only the toast when Escape is pressed inside it', async () => {
    const user = userEvent.setup();
    renderWithProviders(<Page />);
    await user.click(screen.getByRole('button', { name: 'Add to reel' }));
    expect(await screen.findByText('Added to reel')).toBeVisible();
    const notice = toastNode();
    notice.focus();
    expect(notice).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.getByText('Reel open')).toBeVisible();
    expect(screen.queryByText('Added to reel')).not.toBeInTheDocument();
  });
});
