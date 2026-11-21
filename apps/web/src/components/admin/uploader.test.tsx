import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/helpers';
import { Uploader } from './Uploader';

describe('uploader', () => {
  it('says a synthetic story can be used as problem-room proof', () => {
    renderWithProviders(<Uploader kind="final" />);
    expect(screen.getByRole('checkbox', { name: /problem-room proof/i })).toBeInTheDocument();
    expect(screen.queryByText(/test room/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\bdemo\b/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\bbeta\b/i)).not.toBeInTheDocument();
  });

  it('offers Synthetic on a new story and not on a new version', () => {
    const { unmount } = renderWithProviders(<Uploader kind="final" />);
    expect(screen.getByRole('checkbox', { name: 'Synthetic' })).toBeInTheDocument();
    expect(screen.queryByText(/test room/i)).not.toBeInTheDocument();
    unmount();
    renderWithProviders(<Uploader kind="final" videoId="v1" />);
    expect(screen.queryByRole('checkbox', { name: 'Synthetic' })).not.toBeInTheDocument();
  });
});
