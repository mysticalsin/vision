import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/helpers';
import { Uploader } from './Uploader';

describe('uploader', () => {
  it('offers Synthetic on a new story and not on a new version', () => {
    const { unmount } = renderWithProviders(<Uploader kind="final" />);
    expect(screen.getByRole('checkbox', { name: 'Synthetic test story' })).toBeInTheDocument();
    expect(screen.queryByText(/test room/i)).not.toBeInTheDocument();
    unmount();
    renderWithProviders(<Uploader kind="final" videoId="v1" />);
    expect(
      screen.queryByRole('checkbox', { name: 'Synthetic test story' }),
    ).not.toBeInTheDocument();
  });
});
