import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/lib/theme';
import { createQueryClient } from '@/lib/query';
import type { Reel, ReelItem } from '@/lib/viewer';
import { json, stubApi } from '../../test/helpers';
import { ScreeningRoom } from './viewer/ScreeningRoom';

vi.mock('@/components/player/use-player-engine', () => ({
  usePlayerEngine: () => ({
    phase: 'loading',
    error: null,
    levels: [],
    chosen: -1,
    active: -1,
    retry: () => undefined,
    setQuality: () => undefined,
  }),
}));

vi.mock('@/components/player/use-playhead-watchdog', () => ({
  usePlayheadWatchdog: () => undefined,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

function story(videoId: string, title: string, available = true): ReelItem {
  return {
    videoId,
    title,
    durationMs: available ? 1000 : null,
    posterUrl: null,
    chapters: [],
    available,
  };
}

function reel(items: ReelItem[]): Reel {
  return {
    title: 'Synthetic screening',
    message: null,
    expiresAt: null,
    sender: { name: 'Ada', email: 'ada@example.test' },
    viewerEmail: 'buyer@example.test',
    watermark: false,
    items,
  };
}

function mount(items: ReelItem[]) {
  stubApi({
    '/api/public/s/tok/room': () => json({ available: false }),
    '/api/public/s/tok/questions': () => json({ items: [] }),
  });
  const client = createQueryClient();
  const view = render(
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <ScreeningRoom
          token="tok"
          reel={reel(items)}
          onGone={() => undefined}
          onSessionLost={() => undefined}
        />
      </QueryClientProvider>
    </ThemeProvider>,
  );
  return {
    show(next: ReelItem[]) {
      view.rerender(
        <ThemeProvider>
          <QueryClientProvider client={client}>
            <ScreeningRoom
              token="tok"
              reel={reel(next)}
              onGone={() => undefined}
              onSessionLost={() => undefined}
            />
          </QueryClientProvider>
        </ThemeProvider>,
      );
    },
  };
}

const gone = 'These videos are no longer available';

describe('reel handoff', () => {
  it('shows the next story when the one playing leaves the reel', async () => {
    const view = mount([
      story('a', 'First story'),
      story('b', 'Second story'),
      story('c', 'Third story'),
    ]);
    expect(screen.getByRole('heading', { level: 1, name: 'First story' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: gone })).toBeNull();
    view.show([story('b', 'Second story'), story('c', 'Third story')]);
    const heading = await screen.findByRole('heading', { level: 1, name: 'Second story' });
    expect(screen.queryByRole('heading', { name: gone })).toBeNull();
    expect(
      screen.getByText('First story is no longer available. Now showing Second story.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('shows the next remaining story when the one playing is skipped in the middle', async () => {
    const view = mount([
      story('a', 'First story'),
      story('b', 'Second story'),
      story('c', 'Third story'),
    ]);
    await userEvent.click(screen.getByRole('button', { name: /Second story/ }));
    expect(screen.getByRole('heading', { level: 1, name: 'Second story' })).toBeInTheDocument();
    view.show([story('a', 'First story'), story('c', 'Third story')]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Third story' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: gone })).toBeNull();
    expect(
      screen.getByText('Second story is no longer available. Now showing Third story.'),
    ).toBeInTheDocument();
  });

  it('shows the first story still playable when the one playing was the last', async () => {
    const view = mount([
      story('a', 'First story'),
      story('b', 'Second story'),
      story('c', 'Third story'),
    ]);
    await userEvent.click(screen.getByRole('button', { name: /Third story/ }));
    expect(screen.getByRole('heading', { level: 1, name: 'Third story' })).toBeInTheDocument();
    view.show([story('a', 'First story'), story('b', 'Second story')]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'First story' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: gone })).toBeNull();
  });

  it('says the videos are gone only when none can be played', async () => {
    const view = mount([story('a', 'First story'), story('b', 'Second story')]);
    view.show([]);
    const heading = await screen.findByRole('heading', { level: 1, name: gone });
    expect(
      screen.getByText('These videos are no longer available. Ask Ada for an updated screening.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('shows the next story when the one playing stays listed but cannot be played', async () => {
    const view = mount([story('a', 'First story'), story('b', 'Second story')]);
    view.show([story('a', 'First story', false), story('b', 'Second story')]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Second story' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: gone })).toBeNull();
  });

  it('says the videos are gone when every remaining story cannot be played', async () => {
    const view = mount([story('a', 'First story')]);
    view.show([story('a', 'First story', false)]);
    expect(await screen.findByRole('heading', { level: 1, name: gone })).toBeInTheDocument();
  });

  it('keeps the story that is playing when a later one leaves', () => {
    const view = mount([story('a', 'First story'), story('b', 'Second story')]);
    view.show([story('a', 'First story')]);
    expect(screen.getByRole('heading', { level: 1, name: 'First story' })).toBeInTheDocument();
    expect(screen.queryByText(/no longer available/)).toBeNull();
  });

  it('leaves the question field focused when the story that is playing leaves', async () => {
    const view = mount([story('a', 'First story'), story('b', 'Second story')]);
    const field = screen.getByRole('textbox', { name: 'Your question' });
    field.focus();
    view.show([story('b', 'Second story')]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Second story' }),
    ).toBeInTheDocument();
    expect(field).toHaveFocus();
  });
});
