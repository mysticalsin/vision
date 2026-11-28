import { composePage, meetingSource, newsSource, storySource } from '@vision/core';
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { json, renderRoutes, stubApi } from '../../test/helpers';
import DocSharePage from './doc-share';

const page = composePage({
  customer: 'amaris',
  story: storySource(null),
  meeting: meetingSource(null),
  news: newsSource(null),
});

describe('shared landing document', () => {
  beforeEach(() => {
    document.cookie = 'vision_landing_track=; Path=/; Max-Age=0';
    localStorage.clear();
    stubApi({
      '/api/public/d/tok': () =>
        json({
          title: 'The film stays in the room.',
          page: 'amaris',
          passwordRequired: false,
          signIn: 'otp',
        }),
      '/api/public/d/tok/view': () => json({ page, download: true, watermark: null }),
    });
  });

  it('keeps the document files inside the page the tracking sheet clears', async () => {
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    const link = await screen.findByRole('link', { name: 'PowerPoint' });
    const sheet = document.querySelector('.story-page');
    expect(sheet).not.toBeNull();
    expect(sheet).toHaveAttribute('data-sheet', 'open');
    expect(sheet).toContainElement(link);
    expect(screen.getByRole('link', { name: 'Word proposal' })).toHaveAttribute(
      'href',
      '/api/public/d/tok/docx',
    );
    expect(screen.getByRole('link', { name: 'Plain text' })).toHaveAttribute(
      'href',
      '/api/public/d/tok/txt',
    );
  });
});
