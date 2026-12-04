import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SEARCH_SCOPE } from '@/lib/search-scope';
import { renderRoutes } from '../../test/helpers';
import SearchPage from './search';

const HEADER_SENTENCE = 'Find a video by what is said, shown or written in it.';

describe('search header', () => {
  it('names the page and leaves the prompt to the empty state', () => {
    renderRoutes([{ path: '/search', element: <SearchPage /> }], ['/search']);
    expect(screen.getByRole('heading', { level: 1, name: 'Search' })).toBeInTheDocument();
    expect(screen.getByText('Search the library')).toBeInTheDocument();
    expect(screen.getByText(SEARCH_SCOPE)).toBeInTheDocument();
    expect(screen.queryByText(HEADER_SENTENCE)).not.toBeInTheDocument();
  });
});
