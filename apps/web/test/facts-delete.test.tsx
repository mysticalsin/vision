import { onlineManager } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoutes } from '@/router';
import { MEMBER, json, renderRoutes, signedInAs, stubApi } from './helpers';

const fact = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  company: 'mantu',
  kind: 'fact',
  subject: 'TEST legal name',
  value: 'TEST Mantu Group',
  source: 'The legal name is TEST Mantu Group.',
  ownerSection: 'bid.qualify',
  verifiedAt: null,
  reviewDueAt: 1_600_000_000_000,
  overdue: true,
  updatedAt: 1_700_000_000_000,
};

const owner = { ...MEMBER, sections: ['bid', 'bid.qualify', 'platform.admin'] as const };

afterEach(() => {
  onlineManager.setOnline(true);
});

describe('company fact delete screen', () => {
  it('asks before deleting, and cancel leaves the fact', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV': () => json({ fact, revisions: [] }),
    });
    renderRoutes(createRoutes, ['/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV']);
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('dialog', { name: 'Delete this fact?' })).toBeInTheDocument();
    expect(screen.getByText("This can't be undone.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'TEST legal name' })).toBeInTheDocument();
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('DELETE');
  });

  it('returns focus to Delete after Cancel', async () => {
    const user = userEvent.setup();
    stubApi({
      ...signedInAs(owner),
      '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV': () => json({ fact, revisions: [] }),
    });
    renderRoutes(createRoutes, ['/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV']);
    const trigger = await screen.findByRole('button', { name: 'Delete' });
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
  });

  it('returns focus to Delete after Escape', async () => {
    const user = userEvent.setup();
    stubApi({
      ...signedInAs(owner),
      '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV': () => json({ fact, revisions: [] }),
    });
    renderRoutes(createRoutes, ['/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV']);
    const trigger = await screen.findByRole('button', { name: 'Delete' });
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Delete this fact?' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
  });

  it('does not fetch the deleted fact again and focuses the next row', async () => {
    const user = userEvent.setup();
    const first = { ...fact, subject: 'TEST first' };
    const second = {
      ...fact,
      id: '01ARZ3NDEKTSV4RRFFQ69G5FB1',
      subject: 'TEST second',
    };
    let gone = false;
    const calls: string[] = [];
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids/facts': () => json({ facts: gone ? [second] : [first, second] }),
      '/api/bids/facts/overdue': () => json({ facts: [] }),
      '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV': () => json({ fact: first, revisions: [] }),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${path}`);
      if (method === 'DELETE') {
        gone = true;
        return new Response(null, { status: 204 });
      }
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const scheduled = window.setTimeout.bind(window);
    // A 0 ms timer runs before React commits the navigation, while the detail observer is still mounted.
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (timeout === 0 && typeof handler === 'function') {
        handler(...args);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return scheduled(handler, timeout, ...args);
    }) as typeof window.setTimeout;
    const view = renderRoutes(createRoutes, ['/bids/facts']);
    try {
      await user.click(await screen.findByRole('link', { name: 'TEST first' }));
      await user.click(await screen.findByRole('button', { name: 'Delete' }));
      const before = calls.length;
      await user.click(screen.getByRole('button', { name: 'Delete this fact' }));
      const next = await screen.findByRole('link', { name: 'TEST second' });
      const deletedId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
      const detailKey = ['facts', 'one', deletedId] as const;
      const held = () => {
        const query = view.client.getQueryCache().find({ queryKey: detailKey, exact: true });
        if (!query) return;
        expect(query.state.fetchStatus).toBe('idle');
        expect(query.isDisabled()).toBe(true);
      };
      held();
      // Past the 30s stale time and the 30s retry cap, including a refetch scheduled at 2s.
      await vi.advanceTimersByTimeAsync(120_000);
      held();
      const after = calls.slice(before);
      const deleteAt = after.findIndex(
        (line) => line.startsWith('DELETE ') && line.includes(deletedId),
      );
      expect(deleteAt, after.join('\n')).toBeGreaterThanOrEqual(0);
      expect(
        after.slice(deleteAt + 1).filter((line) => line.includes(deletedId)),
        after.join('\n'),
      ).toEqual([]);
      await waitFor(() => expect(document.activeElement).toBe(next));
    } finally {
      window.setTimeout = scheduled;
      vi.useRealTimers();
    }
  });

  it('focuses the next row when its id would break a CSS selector', async () => {
    const user = userEvent.setup();
    const awkward = '01"FACT]ID';
    const first = { ...fact, subject: 'TEST first' };
    const second = { ...fact, id: awkward, subject: 'TEST second' };
    let gone = false;
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids/facts': () => json({ facts: gone ? [second] : [first, second] }),
      '/api/bids/facts/overdue': () => json({ facts: [] }),
      '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV': () => json({ fact: first, revisions: [] }),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        gone = true;
        return new Response(null, { status: 204 });
      }
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    renderRoutes(createRoutes, ['/bids/facts']);
    await user.click(await screen.findByRole('link', { name: 'TEST first' }));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete this fact' }));
    const next = await screen.findByRole('link', { name: 'TEST second' });
    await waitFor(() => expect(document.activeElement).toBe(next));
  });

  it('focuses the company facts heading when the deleted row was the last one', async () => {
    const user = userEvent.setup();
    let gone = false;
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids/facts': () => json({ facts: gone ? [] : [fact] }),
      '/api/bids/facts/overdue': () => json({ facts: [] }),
      '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV': () => json({ fact, revisions: [] }),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        gone = true;
        return new Response(null, { status: 204 });
      }
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    renderRoutes(createRoutes, ['/bids/facts']);
    await user.click(await screen.findByRole('link', { name: 'TEST legal name' }));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete this fact' }));
    const heading = await screen.findByRole('heading', { name: 'Company facts' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('drops a deleted fact from the list and overdue caches while those reads are still in flight', async () => {
    const user = userEvent.setup();
    const deletedId = fact.id;
    const second = {
      ...fact,
      id: '01ARZ3NDEKTSV4RRFFQ69G5FB1',
      subject: 'TEST second',
      overdue: false,
    };
    let deleted = false;
    let releaseList: ((response: Response) => void) | undefined;
    let releaseOverdue: ((response: Response) => void) | undefined;
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids/facts': () => json({ facts: [fact, second] }),
      '/api/bids/facts/overdue': () => json({ facts: [fact] }),
      '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV': () => json({ fact, revisions: [] }),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      const method = init?.method ?? 'GET';
      if (method === 'DELETE') {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      if (deleted && method === 'GET' && path === '/api/bids/facts') {
        return new Promise((resolve) => {
          releaseList = resolve;
        });
      }
      if (deleted && method === 'GET' && path === '/api/bids/facts/overdue') {
        return new Promise((resolve) => {
          releaseOverdue = resolve;
        });
      }
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    const view = renderRoutes(createRoutes, ['/bids/facts']);
    const ids = (key: 'list' | 'overdue') =>
      view.client
        .getQueryData<{ data: { id: string }[] }>(['facts', key])
        ?.data.map((row) => row.id);
    try {
      await user.click(await screen.findByRole('link', { name: 'TEST legal name' }));
      await user.click(await screen.findByRole('button', { name: 'Delete' }));
      await user.click(screen.getByRole('button', { name: 'Delete this fact' }));
      await screen.findByRole('heading', { name: 'Company facts' });
      await waitFor(() => {
        expect(ids('list')).not.toContain(deletedId);
        expect(ids('overdue')).not.toContain(deletedId);
      });
      expect(screen.queryByRole('link', { name: 'TEST legal name' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'TEST second' })).toBeInTheDocument();
      releaseList?.(json({ facts: [fact, second] }));
      releaseOverdue?.(json({ facts: [fact] }));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(ids('list')).not.toContain(deletedId);
      expect(ids('overdue')).not.toContain(deletedId);
      expect(screen.queryByRole('link', { name: 'TEST legal name' })).not.toBeInTheDocument();
    } finally {
      releaseList?.(json({ facts: [second] }));
      releaseOverdue?.(json({ facts: [] }));
    }
  });

  it('hides delete when the caller cannot manage the fact', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.reviews'] }),
      '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV': () =>
        json({ error: { code: 'forbidden', message: 'Forbidden' } }, 403),
    });
    renderRoutes(createRoutes, ['/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV']);
    expect(
      await screen.findByRole('heading', { name: 'You do not have access to do that.' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('shows a plain error when the server fails, and an offline save can be retried', async () => {
    const user = userEvent.setup();
    const raw = 'SQLITE_ERROR: database disk image is malformed';
    const fetchMock = stubApi({
      ...signedInAs(owner),
      '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV': () => json({ fact, revisions: [] }),
      '/api/bids/facts': () => json({ facts: [] }),
      '/api/bids/facts/overdue': () => json({ facts: [] }),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return json({ error: { code: 'internal', message: raw } }, 500);
      }
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    }) as (input: RequestInfo | URL) => Promise<Response>);
    renderRoutes(createRoutes, ['/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV']);
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete this fact' }));
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent('Could not delete. Try again.');
    expect(failed).not.toHaveTextContent('SQLITE_ERROR');
    expect(screen.getByRole('dialog', { name: 'Delete this fact?' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'TEST legal name', hidden: true }),
    ).toBeInTheDocument();

    onlineManager.setOnline(false);
    fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch');
    });
    await user.click(screen.getByRole('button', { name: 'Delete this fact' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/connection/i);
    expect(screen.getByRole('button', { name: 'Delete this fact' })).not.toHaveAttribute(
      'aria-busy',
    );
  });
});
