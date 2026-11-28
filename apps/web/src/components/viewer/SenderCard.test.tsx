import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/helpers';
import { SenderCard } from './SenderCard';

describe('reply by email', () => {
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
      `mailto:${encodeURIComponent('ada@example.com?bcc=evil@example.test')}?subject=${encodeURIComponent('Re: Harbour & walk')}`,
    );
    expect(href).not.toMatch(/[?&]bcc=/);
  });
});
