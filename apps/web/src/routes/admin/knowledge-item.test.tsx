import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { json, renderRoutes, stubApi } from '../../../test/helpers';
import KnowledgeItemPage from './knowledge-item';

const PAYLOAD = '<script>alert(1)</script><img src=x onerror=alert(1)>';

const item = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  title: 'EU proposal',
  kind: 'proposal',
  label: 'sales_knowledge',
  confidentiality: 'internal',
  region: 'EU',
  client: null,
  sector: null,
  year: 2026,
  provenance: {
    adapter: 'upload',
    tenantId: 'local',
    sourceId: 'upload',
    locator: {
      adapter: 'upload',
      filename: 'note.txt',
      mediaType: 'text/plain',
      byteSize: 12,
    },
    title: 'EU proposal',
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

describe('knowledge item text', () => {
  it('renders extracted text as text', async () => {
    stubApi({
      [`/api/admin/knowledge/items/${item.id}`]: () => json({ item, preview: PAYLOAD }),
    });
    const view = renderRoutes(
      [
        { path: '/knowledge/:id', element: <KnowledgeItemPage /> },
        { path: '/knowledge', element: <p>Knowledge</p> },
      ],
      [`/knowledge/${item.id}`],
    );
    expect(await screen.findByText(PAYLOAD)).toBeInTheDocument();
    expect(view.container.querySelector('script')).toBeNull();
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.container.innerHTML).not.toContain('<script>');
    expect(view.container.innerHTML).not.toContain('<img');
    expect(screen.getByRole('link', { name: 'Download the file' })).toHaveAttribute(
      'href',
      `/api/admin/knowledge/items/${item.id}/file`,
    );
  });

  it('says when the preview is only the start of the text', async () => {
    stubApi({
      [`/api/admin/knowledge/items/${item.id}`]: () =>
        json({ item, preview: 'Harbour.', previewTruncated: true }),
    });
    renderRoutes(
      [
        { path: '/knowledge/:id', element: <KnowledgeItemPage /> },
        { path: '/knowledge', element: <p>Knowledge</p> },
      ],
      [`/knowledge/${item.id}`],
    );
    expect(
      await screen.findByText('The preview is only the start of the text.'),
    ).toBeInTheDocument();
  });

  it('marks a page under 80 and leaves 80 unmarked', async () => {
    const withOcr = {
      ...item,
      provenance: {
        ...item.provenance,
        locator: {
          ...item.provenance.locator,
          ocr: {
            derived: true as const,
            confidence: 79,
            corrected: false,
            low: true,
            pages: [
              { page: 1, confidence: 79 },
              { page: 2, confidence: 80 },
            ],
          },
        },
      },
    };
    stubApi({
      [`/api/admin/knowledge/items/${item.id}`]: () => json({ item: withOcr, preview: 'Harbour.' }),
    });
    renderRoutes(
      [
        { path: '/knowledge/:id', element: <KnowledgeItemPage /> },
        { path: '/knowledge', element: <p>Knowledge</p> },
      ],
      [`/knowledge/${item.id}`],
    );
    const warning = await screen.findByText(
      'Page 1 may be misread. Check the text before using it.',
    );
    expect(warning.closest('dl')).toBeNull();
    expect(screen.queryByText(/Page 2 may be misread/)).not.toBeInTheDocument();
  });

  it('asks before deleting', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      [`/api/admin/knowledge/items/${item.id}`]: () => json({ item, preview: 'Harbour.' }),
    });
    const { router } = renderRoutes(
      [
        { path: '/knowledge/:id', element: <KnowledgeItemPage /> },
        { path: '/knowledge', element: <p>Knowledge</p> },
      ],
      [`/knowledge/${item.id}`],
    );
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/knowledge/${item.id}`);
    const sentDelete = () =>
      fetchMock.mock.calls.some((call) => {
        const init = (call as readonly unknown[])[1] as RequestInit | undefined;
        return init?.method === 'DELETE';
      });
    expect(sentDelete()).toBe(false);
    const itemGets = () =>
      fetchMock.mock.calls.filter((call) => {
        const [input, init] = call as readonly unknown[];
        const method = (init as RequestInit | undefined)?.method ?? 'GET';
        return String(input).includes(item.id) && method === 'GET';
      }).length;
    const before = itemGets();
    await user.click(screen.getByRole('button', { name: 'Delete this item' }));
    await waitFor(() => expect(sentDelete()).toBe(true));
    await waitFor(() => expect(router.state.location.pathname).toBe('/knowledge'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(itemGets()).toBe(before);
  });

  it('shows the refusal when a visible item cannot be deleted', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        if (path === `/api/admin/knowledge/items/${item.id}` && init?.method === 'DELETE') {
          return json({ error: { code: 'forbidden', message: 'Admin access required' } }, 403);
        }
        if (path === `/api/admin/knowledge/items/${item.id}`) {
          return json({ item, preview: 'Harbour.' });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    const { router } = renderRoutes(
      [
        { path: '/knowledge/:id', element: <KnowledgeItemPage /> },
        { path: '/knowledge', element: <p>Knowledge list</p> },
      ],
      [`/knowledge/${item.id}`],
    );
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete this item' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Admin access required');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent('EU proposal');
    expect(router.state.location.pathname).toBe(`/knowledge/${item.id}`);
    expect(screen.queryByText('Knowledge list')).not.toBeInTheDocument();
  });

  it('does not call a failed load a missing item', async () => {
    stubApi({
      [`/api/admin/knowledge/items/${item.id}`]: () =>
        json({ error: { code: 'internal', message: 'SQLITE_ERROR: disk' } }, 500),
    });
    renderRoutes(
      [
        { path: '/knowledge/:id', element: <KnowledgeItemPage /> },
        { path: '/knowledge', element: <p>Knowledge</p> },
      ],
      [`/knowledge/${item.id}`],
    );
    expect(await screen.findByText('Could not load')).toBeInTheDocument();
    expect(screen.queryByText('Not found')).not.toBeInTheDocument();
    expect(screen.queryByText(/SQLITE_ERROR/)).not.toBeInTheDocument();
  });
});
