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
    expect(await screen.findByText('Loading')).toBeInTheDocument();
    release(json({ items: [] }));
    expect(await screen.findByText('No items')).toBeInTheDocument();
  });

  it('shows an error when the list fails, not an empty store', async () => {
    stubApi({
      '/api/admin/knowledge/items': () =>
        json({ error: { code: 'internal', message: 'Something went wrong. Try again.' } }, 500),
    });
    page();
    expect(await screen.findByText('Could not load')).toBeInTheDocument();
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
    expect(await screen.findByText('Could not search')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: item.title })).not.toBeInTheDocument();
  });

  it('confirms a new upload, says when the file is already there, and shows a network error', async () => {
    const user = userEvent.setup();
    const file = new File(['hello'], 'note.txt', { type: 'text/plain' });
    stubApi({
      '/api/admin/knowledge/items': () => json({ created: true, item }),
    });
    page();
    await user.selectOptions(screen.getByLabelText('Confidentiality'), 'internal');
    await user.upload(screen.getByLabelText('Upload'), file);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    cleanup();

    stubApi({
      '/api/admin/knowledge/items': () => json({ created: false, item }),
    });
    page();
    await user.selectOptions(screen.getByLabelText('Confidentiality'), 'internal');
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
    await user.selectOptions(screen.getByLabelText('Confidentiality'), 'internal');
    await user.upload(screen.getByLabelText('Upload'), file);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Could not upload')).toBeInTheDocument();
  });

  it('stores a picked file with the filename title and the confidentiality already chosen', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      '/api/admin/knowledge/items': () => json({ items: [], created: true, item }),
    });
    const posts = () =>
      fetchMock.mock.calls.filter((call) => {
        const [url, init] = call as unknown as [unknown, RequestInit | undefined];
        return String(url).includes('/api/admin/knowledge/items') && init?.method === 'POST';
      });
    page();
    await user.upload(
      screen.getByLabelText('Upload'),
      new File(['hello'], 'harbour-note.txt', { type: 'text/plain' }),
    );
    expect(screen.getByLabelText('Title')).toHaveValue('harbour-note');
    expect(posts()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Confidentiality'), 'internal');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
    const body = (posts()[0] as unknown as [unknown, RequestInit])[1].body as FormData;
    expect(body.get('title')).toBe('harbour-note');
    expect(body.get('confidentiality')).toBe('internal');
  });

  it('sends the title and confidentiality chosen before the file', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      '/api/admin/knowledge/items': () => json({ items: [], created: true, item }),
    });
    const posts = () =>
      fetchMock.mock.calls.filter((call) => {
        const [url, init] = call as unknown as [unknown, RequestInit | undefined];
        return String(url).includes('/api/admin/knowledge/items') && init?.method === 'POST';
      });
    page();
    await user.type(screen.getByLabelText('Title'), 'Client note');
    await user.selectOptions(screen.getByLabelText('Confidentiality'), 'named_client');
    await user.upload(
      screen.getByLabelText('Upload'),
      new File(['hello'], 'harbour-note.txt', { type: 'text/plain' }),
    );
    expect(posts()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
    const body = (posts()[0] as unknown as [unknown, RequestInit])[1].body as FormData;
    expect(body.get('title')).toBe('Client note');
    expect(body.get('confidentiality')).toBe('named_client');
  });

  it('disables Save until a confidentiality is chosen', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      '/api/admin/knowledge/items': () => json({ items: [], created: true, item }),
    });
    const posts = () =>
      fetchMock.mock.calls.filter((call) => {
        const [url, init] = call as unknown as [unknown, RequestInit | undefined];
        return String(url).includes('/api/admin/knowledge/items') && init?.method === 'POST';
      });
    page();
    expect((screen.getByLabelText('Confidentiality') as HTMLSelectElement).value).toBe('');
    await user.upload(
      screen.getByLabelText('Upload'),
      new File(['hello'], 'harbour-note.txt', { type: 'text/plain' }),
    );
    const save = await screen.findByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    expect(posts()).toHaveLength(0);
    await user.selectOptions(screen.getByLabelText('Confidentiality'), 'named_client');
    expect(save).toBeEnabled();
    await user.click(save);
    expect(posts()).toHaveLength(1);
    const body = (posts()[0] as unknown as [unknown, RequestInit])[1].body as FormData;
    expect(body.get('confidentiality')).toBe('named_client');
    expect(body.get('title')).toBe('harbour-note');
  });

  it('picking a file and then cancelling leaves 0 rows and 0 R2 objects', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      '/api/admin/knowledge/items': () => json({ items: [], created: true, item }),
    });
    const posts = () =>
      fetchMock.mock.calls.filter((call) => {
        const [url, init] = call as unknown as [unknown, RequestInit | undefined];
        return String(url).includes('/api/admin/knowledge/items') && init?.method === 'POST';
      });
    page();
    await user.upload(
      screen.getByLabelText('Upload'),
      new File(['hello'], 'harbour-note.txt', { type: 'text/plain' }),
    );
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(posts()).toHaveLength(0);
    expect(screen.queryByText('harbour-note.txt')).not.toBeInTheDocument();
  });

  it('refuses an empty file and an unsupported type before Save', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      '/api/admin/knowledge/items': () => json({ items: [] }),
    });
    const posts = () =>
      fetchMock.mock.calls.filter((call) => {
        const [, init] = call as unknown as [unknown, RequestInit | undefined];
        return init?.method === 'POST';
      });
    page();
    await user.upload(
      screen.getByLabelText('Upload'),
      new File([], 'empty.txt', { type: 'text/plain' }),
    );
    expect(await screen.findByText('That file is empty')).toBeInTheDocument();
    await user.upload(
      screen.getByLabelText('Upload'),
      new File(['<p>Northwind</p>'], 'note.html', { type: 'text/html' }),
    );
    expect(await screen.findByText('That file type is not supported')).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });

  it('lists confidentiality strictest first, saying who can see each', () => {
    stubApi({
      '/api/admin/knowledge/items': () => json({ items: [] }),
    });
    page();
    const select = screen.getByLabelText('Confidentiality') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      'Choose',
      'Internal: only you and admins',
      'Named client: anyone with Knowledge',
      'External: anyone with Knowledge',
    ]);
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      '',
      'internal',
      'named_client',
      'external',
    ]);
  });

  it('adds pasted text', async () => {
    const user = userEvent.setup();
    stubApi({
      '/api/admin/knowledge/items': () => json({ created: true, item }),
    });
    page();
    await user.selectOptions(screen.getByLabelText('Confidentiality'), 'internal');
    await user.type(screen.getByLabelText('Paste'), 'Northwind keeps the regional proposal');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Uploaded')).toBeInTheDocument();
    expect(screen.getByText('pasted.txt')).toBeInTheDocument();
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
    expect(await screen.findByText('Could not search')).toBeInTheDocument();
  });
});
