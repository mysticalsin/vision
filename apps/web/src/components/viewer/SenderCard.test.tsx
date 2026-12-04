import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/helpers';
import { SenderCard } from './SenderCard';

describe('reply by email', () => {
  it('keeps the @ delimiter intact for normal addresses', () => {
    renderWithProviders(
      <SenderCard
        sender={{ name: 'Ada', email: 'ada@example.com' }}
        title="Harbour & walk"
        message={null}
        expiresAt={null}
      />,
    );
    const href = screen.getByRole('link', { name: 'Reply by email' }).getAttribute('href');
    expect(href).toBe(`mailto:ada@example.com?subject=${encodeURIComponent('Re: Harbour & walk')}`);
  });

  it('keeps extra mail headers out of the address', () => {
    renderWithProviders(
      <SenderCard
        sender={{ name: 'Ada', email: 'ada@example.com?bcc=evil@example.test' }}
        title="Harbour & walk"
        message={null}
        expiresAt={null}
      />,
    );
    const href = screen.getByRole('link', { name: 'Reply by email' }).getAttribute('href');
    expect(href).toBe(
      `mailto:ada@${encodeURIComponent('example.com?bcc=evil@example.test')}?subject=${encodeURIComponent('Re: Harbour & walk')}`,
    );
    expect(href).not.toMatch(/[?&]bcc=/);
  });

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
