import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '../../test/helpers';
import SearchPage from './search';

const HEADER_SENTENCE = 'Find a video by what is said, shown or written in it.';
const EMPTY_PROMPT =
  'Describe what you are looking for: a topic, a customer, a phrase said in a video.';

describe('search header', () => {
  it('names the page and leaves the prompt to the empty state', () => {
    renderRoutes([{ path: '/search', element: <SearchPage /> }], ['/search']);
    expect(screen.getByRole('heading', { level: 1, name: 'Search' })).toBeInTheDocument();
    expect(screen.getByText('Search the library')).toBeInTheDocument();
    expect(screen.getByText(EMPTY_PROMPT)).toBeInTheDocument();
    expect(screen.queryByText(HEADER_SENTENCE)).not.toBeInTheDocument();
  });
});
