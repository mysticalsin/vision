import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { json, renderRoutes, stubApi } from '../../test/helpers';
import NewScreeningPage from './screening-new';

// jsdom has no ResizeObserver, which the watermark switch measures with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

/** Crockford base32, 26 characters: a synthetic video id the builder accepts. */
const VIDEO_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

const video = {
  id: VIDEO_ID,
  title: 'Synthetic reel',
  section: 'anonymised' as const,
  posterUrl: null,
  durationMs: 10_000,
  serviceLine: null,
  offer: null,
  language: 'en',
  customers: [],
  ownerName: null,
  publishedAt: 1_700_000_000_000,
  description: null,
  summary: null,
  chapters: [],
  transcript: [],
  useCases: [],
};

describe('new screening submit', () => {
  const pending: ((response: Response) => void)[] = [];

  afterEach(() => {
    for (const resolve of pending.splice(0)) {
      resolve(
        json(
          {
            id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
            url: 'https://vision.example.invalid/s/synthetic-token',
            emailDelivery: 'none',
            invitedCount: 0,
            failedRecipients: [],
          },
          201,
        ),
      );
    }
  });

  it('two requestSubmit calls produce one POST', async () => {
    let posts = 0;
    stubApi({
      // The form loads the reel through the card batch, not the single-video detail.
      '/api/videos/cards': () => json({ items: [video] }),
      '/api/shares/preflight': () => json({ gate: 'off', verdicts: [], unavailable: [] }),
      '/api/shares': () => {
        posts += 1;
        return new Promise<Response>((resolve) => pending.push(resolve));
      },
    });
    renderRoutes(
      [{ path: '/screenings/new', element: <NewScreeningPage /> }],
      [`/screenings/new?videos=${VIDEO_ID}`],
    );

    expect(await screen.findByText('Synthetic reel')).toBeVisible();
    const button = screen.getByRole('button', { name: 'Create screening' });
    expect(button).toBeEnabled();
    const form = button.closest('form');
    if (!(form instanceof HTMLFormElement)) throw new Error('missing form');

    form.requestSubmit();
    form.requestSubmit();
    await waitFor(() => expect(posts).toBeGreaterThan(0));
    expect(posts).toBe(1);

    const resolve = pending[0];
    if (!resolve) throw new Error('missing request');
    resolve(
      json({ error: { code: 'http_500', message: 'The screening could not be created.' } }, 500),
    );
    expect(await screen.findByText(/could not be created/)).toBeInTheDocument();
    form.requestSubmit();
    await waitFor(() => expect(posts).toBe(2));
  });

  it('sends a fully public screening with no organisation lock', async () => {
    const fetchMock = stubApi({
      '/api/videos/cards': () => json({ items: [video] }),
      '/api/shares/preflight': () => json({ gate: 'off', verdicts: [], unavailable: [] }),
      '/api/shares': () =>
        json(
          {
            id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
            url: 'https://vision.example.invalid/s/synthetic-token',
            emailDelivery: 'none',
            invitedCount: 0,
            failedRecipients: [],
          },
          201,
        ),
    });
    renderRoutes(
      [{ path: '/screenings/new', element: <NewScreeningPage /> }],
      [`/screenings/new?videos=${VIDEO_ID}`],
    );
    expect(await screen.findByText('Synthetic reel')).toBeVisible();
    await userEvent.click(screen.getByRole('radio', { name: /Fully public/ }));
    expect(screen.getByLabelText('Summary')).toHaveTextContent('Fully public. No email.');
    const form = screen.getByRole('button', { name: 'Create screening' }).closest('form');
    if (!(form instanceof HTMLFormElement)) throw new Error('missing form');
    form.requestSubmit();
    const calls = () => fetchMock.mock.calls as unknown as [string, RequestInit | undefined][];
    await waitFor(() =>
      expect(calls().some((call) => call[0] === '/api/shares' && call[1]?.method === 'POST')).toBe(
        true,
      ),
    );
    const post = calls().find((call) => call[0] === '/api/shares' && call[1]?.method === 'POST');
    const body = JSON.parse(String(post?.[1]?.body)) as {
      access: string;
      domainLock?: string[];
    };
    expect(body.access).toBe('public');
    expect(body.domainLock).toBeUndefined();
  });
});
