import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, stubApi } from '../../test/helpers';
import { renderWithProviders } from '../../test/helpers';
import { useScreeningReel, type Reel } from '@/lib/viewer';

afterEach(() => {
  vi.unstubAllGlobals();
});

function reel(title: string | null): Reel {
  return {
    title: 'Synthetic screening',
    message: null,
    expiresAt: null,
    sender: { name: 'Ada', email: 'ada@example.test' },
    viewerEmail: 'buyer@example.test',
    watermark: false,
    items: title
      ? [
          {
            videoId: 'v1',
            title,
            durationMs: 1000,
            posterUrl: null,
            chapters: [],
            available: true,
          },
        ]
      : [],
  };
}

function Shown() {
  const query = useScreeningReel('tok');
  return <h1>{query.data?.items[0]?.title ?? 'No story'}</h1>;
}

describe('screening reel', () => {
  it('loads the story again when the window becomes visible', async () => {
    let title: string | null = 'Synthetic story';
    const fetchMock = stubApi({
      '/api/public/s/tok/reel': () => json(reel(title)),
    });
    renderWithProviders(<Shown />);
    expect(await screen.findByRole('heading', { name: 'Synthetic story' })).toBeInTheDocument();
    title = null;
    window.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'No story' })).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
