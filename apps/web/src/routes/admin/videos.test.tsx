import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, renderRoutes, stubApi } from '../../../test/helpers';
import VideosPage from './videos';

const SCOPE_SENTENCE = 'Every video in the library, published or not.';

describe('videos header', () => {
  it('names the page and leaves published or not to the state filters', () => {
    stubApi({
      '/api/admin/videos': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes([{ path: '/admin/videos', element: <VideosPage /> }], ['/admin/videos']);
    expect(screen.getByRole('heading', { level: 1, name: 'Videos' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Published' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archived' })).toBeInTheDocument();
    expect(screen.queryByText(SCOPE_SENTENCE)).not.toBeInTheDocument();
  });
});
