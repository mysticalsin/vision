import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { json, renderRoutes } from '../../../test/helpers';
import { Hero } from './Hero';
import { VideoCard as VideoCardView } from './VideoCard';
import type { VideoCard } from '@/lib/library';

const video = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  title: 'Harbour walk',
  section: 'customers',
  posterUrl: null,
  durationMs: 1000,
  serviceLine: null,
  offer: null,
  language: null,
  customers: [
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Cedar' },
    { id: 'd', name: 'Delta' },
  ],
  customerOverflow: 2,
  ownerName: null,
  publishedAt: null,
} as VideoCard;

describe('customer overflow', () => {
  it('renders +N more as text, not a link to a customer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ error: { code: 'not_found', message: 'No' } }, 404)),
    );
    renderRoutes([{ path: '/', element: <Hero video={video} /> }], ['/']);
    expect(await screen.findByText('Alpha, Cedar, Delta, +2 more')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /\+2 more/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /customers\/more/ })).not.toBeInTheDocument();
  });

  it('keeps +N more outside the truncated names on a card', async () => {
    renderRoutes([{ path: '/', element: <VideoCardView video={video} /> }], ['/']);
    const more = await screen.findByText(', +2 more');
    expect(more).toHaveClass('shrink-0');
    expect(more.closest('.truncate')).toBeNull();
    expect(more.previousElementSibling).toHaveTextContent('Alpha, Cedar, Delta');
    expect(more.parentElement).toHaveTextContent('Alpha, Cedar, Delta, +2 more');
  });
});
