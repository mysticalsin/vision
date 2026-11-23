import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, stubApi } from '../../test/helpers';
import { renderWithProviders } from '../../test/helpers';
import { useScreeningReel, type Reel } from '@/lib/viewer';

const visibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');

/** The event a browser fires on the document when a tab is hidden or shown. It does not bubble to the window. */
function setDocumentVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState');
  if (visibility) Object.defineProperty(Document.prototype, 'visibilityState', visibility);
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
  it('loads the story again when the document is hidden and then shown', async () => {
    let title: string | null = 'Synthetic story';
    const fetchMock = stubApi({
      '/api/public/s/tok/reel': () => json(reel(title)),
    });
    renderWithProviders(<Shown />);
    expect(await screen.findByRole('heading', { name: 'Synthetic story' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    title = null;
    // The query client's focus listener is on window. A real tab change does not dispatch there.
    window.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.getByRole('heading', { name: 'Synthetic story' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setDocumentVisibility('hidden');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setDocumentVisibility('visible');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'No story' })).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(document.visibilityState).toBe('visible');
  });
});
