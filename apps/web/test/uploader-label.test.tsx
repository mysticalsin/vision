import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Uploader } from '@/components/admin/Uploader';
import { renderWithProviders } from './helpers';

describe('uploader synthetic label', () => {
  it('names the control, explains it, and does not lead the form with it', async () => {
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<Uploader kind="final" />);
    const box = screen.getByRole('checkbox', { name: 'Synthetic test story' });
    expect(box).toHaveAccessibleDescription(/problem room can use it as proof/i);
    const choose = screen.getByRole('button', { name: 'Choose videos' });
    expect(choose.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(box);
    expect(box).toBeChecked();
    unmount();

    renderWithProviders(<Uploader kind="final" videoId="v1" />);
    expect(
      screen.queryByRole('checkbox', { name: 'Synthetic test story' }),
    ).not.toBeInTheDocument();
  });
});
