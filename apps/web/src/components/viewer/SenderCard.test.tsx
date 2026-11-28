import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/helpers';
import { SenderCard } from './SenderCard';

describe('sender card text', () => {
  it('shows the name and the note without a bidi mark', () => {
    renderWithProviders(
      <SenderCard
        sender={{ name: `Ada${'\u202E'} Lovelace`, email: 'ada@example.com' }}
        title="Harbour"
        message={`Hello${'\u202E'}\nthere`}
        expiresAt={null}
      />,
    );
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText(/Hello/)).toHaveTextContent('Hello there');
    expect(document.body.textContent ?? '').not.toContain('\u202E');
  });
});
