import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, renderRoutes } from '../../../test/helpers';
import ReviewQueuePage from './review-queue';

const OLDER = '01HF7YAT006JHFG3D69AQ8PF8N';
const NEWER = '01HF7YAT006JHFG3D69AQ8PF8P';

function queueItem(title: string, versionId: string) {
  return {
    videoId: '01HF7YAT006JHFG3D69AQ8PF8M',
    versionId,
    versionNumber: 1,
    title,
    posterUrl: null,
    uploadedAt: 1_700_000_000_000,
    uploadedBy: 'ada@example.test',
    isNewVersion: false,
    detections: { pending: 0, total: 0 },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('review queue page', () => {
  it('asks for the next page when the queue is longer than one response', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        if (url.includes('cursor=')) {
          return json({ items: [queueItem('Newer synthetic', NEWER)], nextCursor: null });
        }
        return json({
          items: [queueItem('Older synthetic', OLDER)],
          nextCursor: `1700000000000:${OLDER}`,
        });
      }),
    );

    renderRoutes([{ path: '/admin/review', Component: ReviewQueuePage }], ['/admin/review']);
    expect(await screen.findByRole('heading', { name: 'Older synthetic' })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('heading', { name: 'Newer synthetic' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    expect(urls.some((url) => url.includes('/api/admin/review-queue?limit=25'))).toBe(true);
    expect(urls.some((url) => url.includes('cursor=1700000000000'))).toBe(true);
  });
});
