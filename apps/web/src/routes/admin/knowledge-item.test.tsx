import { screen } from '@testing-library/react';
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
    expect(
      await screen.findByText('Page 1 may be misread. Check the text before using it.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Page 2 may be misread/)).not.toBeInTheDocument();
  });

  it('asks before deleting', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      [`/api/admin/knowledge/items/${item.id}`]: () => json({ item, preview: 'Harbour.' }),
    });
    renderRoutes(
      [
        { path: '/knowledge/:id', element: <KnowledgeItemPage /> },
        { path: '/knowledge', element: <p>Knowledge</p> },
      ],
      [`/knowledge/${item.id}`],
    );
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    const sentDelete = () =>
      fetchMock.mock.calls.some((call) => {
        const init = (call as readonly unknown[])[1] as RequestInit | undefined;
        return init?.method === 'DELETE';
      });
    expect(sentDelete()).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Delete this item' }));
    expect(sentDelete()).toBe(true);
  });

  it('shows an unknown item in one sentence and keeps the item they can see', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        if (path === `/api/admin/knowledge/items/${item.id}` && init?.method === 'DELETE') {
          return json({ error: { code: 'not_found', message: 'Knowledge item not found' } }, 404);
        }
        if (path === `/api/admin/knowledge/items/${item.id}`) {
          return json({ item, preview: 'Harbour external note' });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    const view = renderRoutes(
      [
        { path: '/knowledge/:id', element: <KnowledgeItemPage /> },
        { path: '/knowledge', element: <p>Knowledge list</p> },
      ],
      [`/knowledge/${item.id}`],
    );
    expect(await screen.findByText('Harbour external note')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete this item' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Knowledge item not found');
    expect(alert.textContent?.split(/[.!?]/).filter((part) => part.trim() !== '')).toEqual([
      'Knowledge item not found',
    ]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'EU proposal' })).toBeInTheDocument();
    expect(screen.getByText('Harbour external note')).toBeInTheDocument();
    expect(view.container).not.toHaveTextContent('Knowledge list');
    expect(screen.queryByText('Not found')).not.toBeInTheDocument();
  });
});
