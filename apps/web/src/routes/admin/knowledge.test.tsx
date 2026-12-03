import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { json, renderRoutes, stubApi } from '../../../test/helpers';
import KnowledgePage from './knowledge';

const item = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  title: 'Northwind harbour proposal',
  kind: 'proposal',
  label: 'sales_knowledge',
  confidentiality: 'internal',
  region: 'EU',
  client: 'Northwind',
  sector: 'Logistics',
  year: 2026,
  provenance: {
    adapter: 'upload',
    tenantId: 'local',
    sourceId: 'upload',
    locator: { adapter: 'upload', filename: 'note.txt', mediaType: 'text/plain', byteSize: 4 },
    title: 'Northwind harbour proposal',
    webUrl: null,
    author: null,
    sourceModifiedAt: null,
    retrievedAt: 1_700_000_000_000,
    retrievedBy: '01ADMIN',
    contentSha256: 'ab'.repeat(32),
    rights: {
      status: 'unreviewed',
      audience: null,
      channels: [],
      expiresAt: null,
      reviewDueAt: null,
    },
    confidentiality: 'internal',
    region: 'EU',
  },
};

const page = () =>
  renderRoutes([{ path: '/admin/knowledge', element: <KnowledgePage /> }], ['/admin/knowledge']);

describe('knowledge page states', () => {
  it('starts confidentiality blank and requires a choice', async () => {
    stubApi({
      '/api/admin/knowledge/items': () => json({ items: [] }),
    });
    page();
    const select = await screen.findByLabelText('Confidentiality');
    expect(select).toHaveValue('');
    expect(select).toBeRequired();
    expect(screen.getByRole('option', { name: 'Choose' })).toBeInTheDocument();
  });

  it('shows loading, then an empty store', async () => {
    let release: (response: Response) => void = () => {};
    stubApi({
      '/api/admin/knowledge/items': () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    page();
    expect(screen.getByRole('heading', { name: 'Knowledge' })).toBeInTheDocument();
    expect(await screen.findByRole('status')).toHaveTextContent('Loading');
    release(json({ items: [] }));
    expect(await screen.findByText('No items')).toBeInTheDocument();
  });

  it('shows an error when the list fails, not an empty store', async () => {
    stubApi({
      '/api/admin/knowledge/items': () =>
        json({ error: { code: 'internal', message: 'Something went wrong. Try again.' } }, 500),
    });
    page();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load');
    expect(screen.queryByText('No items')).not.toBeInTheDocument();
  });

  it('shows no results, and a search error instead of the list', async () => {
    const user = userEvent.setup();
    stubApi({
      '/api/admin/knowledge/items': () => json({ items: [item] }),
      '/api/admin/knowledge/search': () => json({ hits: [] }),
    });
    page();
    expect(await screen.findByText(item.title)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Search'), 'harbour');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('No results')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: item.title })).not.toBeInTheDocument();
    cleanup();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input).split('?')[0] ?? '';
        if (path.endsWith('/api/admin/knowledge/items')) return json({ items: [item] });
        if (path.endsWith('/api/admin/knowledge/search')) {
          return json(
            { error: { code: 'internal', message: 'Something went wrong. Try again.' } },
            500,
          );
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    page();
    expect(await screen.findByText(item.title)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Search'), 'harbour');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not search');
    expect(screen.queryByRole('link', { name: item.title })).not.toBeInTheDocument();
  });

  it('clear empties the search form and shows the list again', async () => {
    const user = userEvent.setup();
    stubApi({
      '/api/admin/knowledge/items': () => json({ items: [item] }),
      '/api/admin/knowledge/search': () => json({ hits: [] }),
    });
    page();
    expect(await screen.findByRole('link', { name: item.title })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Search'), 'harbour');
    const filterYear = document.getElementById('filter-year') as HTMLInputElement;
    await user.type(filterYear, '2020');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('No results')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByLabelText('Search')).toHaveValue('');
    expect(filterYear).toHaveValue('');
    expect(screen.getByRole('link', { name: item.title })).toBeInTheDocument();
    expect(screen.queryByText('No results')).not.toBeInTheDocument();
  });

  it('confirms a new upload, says when the file is already there, and shows a network error', async () => {
    const user = userEvent.setup();
    const file = new File(['hello'], 'note.txt', { type: 'text/plain' });
    stubApi({
      '/api/admin/knowledge/items': () => json({ created: true, item }),
    });
    page();
    await user.selectOptions(await screen.findByLabelText('Confidentiality'), 'internal');
    await user.upload(screen.getByLabelText('Upload'), file);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    cleanup();

    stubApi({
      '/api/admin/knowledge/items': () => json({ created: false, item }),
    });
    page();
    await user.selectOptions(await screen.findByLabelText('Confidentiality'), 'internal');
    await user.upload(screen.getByLabelText('Upload'), file);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('That file is already here')).toBeInTheDocument();
    cleanup();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    page();
    await user.selectOptions(await screen.findByLabelText('Confidentiality'), 'internal');
    await user.upload(screen.getByLabelText('Upload'), file);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Could not upload')).toBeInTheDocument();
  });

  it('shows a normal upload refusal and hides a raw database error', async () => {
    const user = userEvent.setup();
    const file = new File(['hello'], 'note.txt', { type: 'text/plain' });
    stubApi({
      '/api/admin/knowledge/items': () =>
        json({ error: { code: 'validation', message: 'That file is too large' } }, 400),
    });
    page();
    await user.selectOptions(await screen.findByLabelText('Confidentiality'), 'internal');
    await user.upload(screen.getByLabelText('Upload'), file);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('That file is too large')).toBeInTheDocument();
    cleanup();

    stubApi({
      '/api/admin/knowledge/items': () =>
        json(
          { error: { code: 'internal', message: 'Failed query: select "email" from users' } },
          500,
        ),
    });
    page();
    await user.selectOptions(await screen.findByLabelText('Confidentiality'), 'internal');
    await user.upload(screen.getByLabelText('Upload'), file);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument();
    expect(screen.queryByText(/Failed query/)).not.toBeInTheDocument();
    expect(screen.queryByText(/select "email"/)).not.toBeInTheDocument();
  });

  it('shows a network error when search cannot be reached', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input).split('?')[0] ?? '';
        if (path.endsWith('/api/admin/knowledge/search')) throw new TypeError('Failed to fetch');
        if (path.endsWith('/api/admin/knowledge/items')) return json({ items: [item] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    page();
    await user.type(await screen.findByLabelText('Search'), 'harbour');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not search');
  });

  it('names each field once, and puts the title before the uploader', async () => {
    stubApi({
      '/api/admin/knowledge/items': () => json({ items: [] }),
    });
    page();
    expect(await screen.findByText('No items')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Kind')).toHaveLength(1);
    expect(screen.getAllByLabelText('Label')).toHaveLength(1);
    expect(screen.getAllByLabelText('Region')).toHaveLength(1);
    expect(screen.getAllByLabelText('Year')).toHaveLength(1);
    expect(screen.getByLabelText('Search kind')).toBeInTheDocument();
    expect(screen.getByLabelText('Search label')).toBeInTheDocument();
    expect(screen.getByLabelText('Search region')).toBeInTheDocument();
    expect(screen.getByLabelText('Search year')).toBeInTheDocument();
    const title = screen.getByLabelText('Title');
    const upload = screen.getByLabelText('Upload');
    expect(title.compareDocumentPosition(upload) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('does not store an empty title as pasted.txt', async () => {
    const user = userEvent.setup();
    stubApi({
      '/api/admin/knowledge/items': () => json({ created: true, item }),
    });
    page();
    await user.selectOptions(await screen.findByLabelText('Confidentiality'), 'internal');
    await user.type(screen.getByLabelText('Paste'), 'Northwind keeps the regional proposal');
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.queryByText('pasted.txt')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Title'), 'Harbour note');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Harbour note.txt')).toBeInTheDocument();
    expect(screen.queryByText('pasted.txt')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(screen.queryByText('pasted.txt')).not.toBeInTheDocument();
  });
});
