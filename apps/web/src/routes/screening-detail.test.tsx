import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '@/components/shell/AppShell';
import { formatDate } from '@/lib/format';
import type { ShareDetail, ShareQuestions } from '@/lib/shares';
import { clearToasts } from '@/components/ui/toast';
import { json, renderRoutes } from '../../test/helpers';
import ScreeningDetailPage from './screening-detail';

const NOW = Date.UTC(2026, 10, 3, 16, 44, 0);

const detail: ShareDetail = {
  share: {
    id: 's1',
    title: 'Synthetic screening',
    message: null,
    createdBy: { id: 'u1', name: 'Mia' },
    createdAt: NOW,
    expiresAt: NOW + 86_400_000,
    revokedAt: null,
    flaggedAt: null,
    watermark: true,
    namedAckAt: null,
    status: 'active',
  },
  items: [{ videoId: 'v1', title: 'Demo', posterUrl: null, status: 'available' }],
  viewers: [
    {
      email: 'ada@example.com',
      origin: 'invited',
      opens: 2,
      plays: 1,
      watchedMs: 4_000,
      completionByVideo: { v1: 0.5 },
      firstSeen: NOW,
      lastSeen: NOW,
    },
  ],
  viewersTruncated: false,
  totals: {
    opens: 2,
    plays: 1,
    watchedMs: 4_000,
    viewers: 1,
    forwards: 0,
    averageCompletion: 0.5,
  },
  videoCompletion: [{ videoId: 'v1', average: 0.5, started: 1 }],
  timeline: [{ email: 'ada@example.com', type: 'open', videoId: 'v1', at: NOW }],
};

const emptyDetail: ShareDetail = {
  ...detail,
  viewers: [],
  viewersTruncated: false,
  totals: {
    ...detail.totals,
    opens: 0,
    plays: 0,
    watchedMs: 0,
    viewers: 0,
    averageCompletion: null,
  },
  videoCompletion: [{ videoId: 'v1', average: null, started: 0 }],
  timeline: [],
};

const noQuestions: ShareQuestions = {
  items: [],
  truncated: false,
  brief: { open: 0, awaitingConfirmation: 0, resolved: 0, text: '' },
};
/** The questions panel's request: these tests are about the screening itself, so it answers with an empty queue. */
const isQuestions = (input: RequestInfo | URL) => String(input).endsWith('/questions');

function renderDetail() {
  return renderRoutes(
    [{ path: '/screenings/:id', element: <ScreeningDetailPage /> }],
    ['/screenings/s1'],
  );
}

describe('screening detail states', () => {
  beforeEach(() => {
    clearToasts();
  });

  it('makes a screening public and then requires email again', async () => {
    let mode: 'email' | 'public' = 'email';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (isQuestions(input)) return json(noQuestions);
        if (String(input).endsWith('/api/shares/s1') && init?.method === 'PATCH') {
          mode = (JSON.parse(String(init.body)) as { access: 'email' | 'public' }).access;
          return json({ id: 's1', accessMode: mode, domainLock: null });
        }
        return json({
          ...detail,
          share: {
            ...detail.share,
            accessMode: mode,
            domainLock: mode === 'public' ? null : ['client.com'],
          },
        });
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    expect(await screen.findByText(/Limited to client.com/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Make fully public' }));
    const openDialog = await screen.findByRole('dialog', {
      name: 'Make this screening fully public?',
    });
    expect(openDialog).toHaveTextContent('client.com');
    await user.click(within(openDialog).getByRole('button', { name: 'Make fully public' }));
    expect(await screen.findByText(/Fully public\. No email\./)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Require email' }));
    const closeDialog = await screen.findByRole('dialog', { name: 'Require an email again?' });
    await user.click(within(closeDialog).getByRole('button', { name: 'Require email' }));
    expect(await screen.findByText(/Email required/)).toBeVisible();
    expect(screen.queryByText(/Fully public\. No email\./)).toBeNull();
  });

  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('announces loading, then the populated screening', async () => {
    let release: ((response: Response) => void) | undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        isQuestions(input) ? Promise.resolve(json(noQuestions)) : gate,
      ),
    );
    renderDetail();
    expect(await screen.findByRole('status')).toHaveTextContent('Loading screening');
    expect(screen.queryByRole('alert')).toBeNull();
    if (!release) throw new Error('missing release');
    release(json(detail));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Synthetic screening' }),
    ).toBeVisible();
    expect(screen.getAllByText('ada@example.com').length).toBeGreaterThan(0);
    expect(screen.getAllByText('50%').length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lists a viewer who declined tracking instead of the empty state', async () => {
    const declined: ShareDetail = {
      ...emptyDetail,
      viewers: [
        {
          email: 'viewer5@vision-test.test',
          origin: 'invited',
          opens: null,
          plays: null,
          watchedMs: null,
          completionByVideo: null,
          firstSeen: NOW,
          lastSeen: NOW,
        },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        isQuestions(input) ? json(noQuestions) : json(declined),
      ),
    );
    renderDetail();
    const table = await screen.findByRole('table', { name: 'Viewers' });
    expect(screen.queryByText('No views yet')).toBeNull();
    expect(screen.getByTestId('kpi-Viewers')).toHaveTextContent('0');
    const row = within(table).getByRole('row', { name: /viewer5@vision-test.test/ });
    expect(within(row).getAllByText('Declined tracking')).toHaveLength(2);
    expect(within(row).queryByText('—')).toBeNull();
  });

  it('labels a buyer who declined tracking instead of blank figures', async () => {
    const declined: ShareDetail = {
      ...emptyDetail,
      viewers: [
        {
          email: 'viewer5@vision-test.test',
          origin: 'invited',
          opens: null,
          plays: null,
          watchedMs: null,
          completionByVideo: null,
          firstSeen: NOW,
          lastSeen: NOW,
        },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        isQuestions(input) ? json(noQuestions) : json(declined),
      ),
    );
    renderDetail();
    const row = within(await screen.findByRole('table', { name: 'Viewers' })).getByRole('row', {
      name: /viewer5@vision-test.test/,
    });
    expect(within(row).getAllByText('Declined tracking')).toHaveLength(2);
    expect(within(row).queryByText('—')).toBeNull();
  });

  it('shows the empty copy when nobody has viewed it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        isQuestions(input) ? json(noQuestions) : json(emptyDetail),
      ),
    );
    renderDetail();
    expect(await screen.findByText('No views yet')).toBeInTheDocument();
    expect(screen.getByText('Nobody has started it yet')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('table', { name: 'Viewers' })).toBeNull();
  });

  it('announces a load failure and retries it from the keyboard', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    let fail = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        isQuestions(input)
          ? json(noQuestions)
          : fail
            ? json(
                { error: { code: 'unavailable', message: 'The screening service is down.' } },
                400,
              )
            : json(detail),
      ),
    );
    const user = userEvent.setup();
    try {
      renderDetail();
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Could not load this screening');
      expect(alert).toHaveTextContent('The screening service is down.');
      expect(screen.queryByRole('heading', { level: 1, name: 'Synthetic screening' })).toBeNull();

      const retry = screen.getByRole('button', { name: 'Try again' });
      retry.focus();
      expect(retry).toHaveFocus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(rejections).toEqual([]);

      fail = false;
      await user.keyboard('{Enter}');
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Synthetic screening' }),
      ).toBeVisible();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('keeps the loaded screening when a refresh fails, and retries in place', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    let fail = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        isQuestions(input)
          ? json(noQuestions)
          : fail
            ? json(
                { error: { code: 'unavailable', message: 'The screening service is down.' } },
                400,
              )
            : json(detail),
      ),
    );
    const user = userEvent.setup();
    try {
      const { client } = renderDetail();
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Synthetic screening' }),
      ).toBeVisible();
      fail = true;
      await expect(client.invalidateQueries({ queryKey: ['shares'] })).resolves.toBeUndefined();
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Could not refresh this screening.');
      expect(alert).toHaveTextContent('The screening service is down.');
      expect(screen.getByRole('heading', { level: 1, name: 'Synthetic screening' })).toBeVisible();
      expect(screen.getAllByText('ada@example.com').length).toBeGreaterThan(0);
      expect(rejections).toEqual([]);

      const retry = screen.getByRole('button', { name: 'Try again' });
      retry.focus();
      expect(retry).toHaveFocus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
      expect(screen.getByRole('heading', { level: 1, name: 'Synthetic screening' })).toBeVisible();
      expect(rejections).toEqual([]);

      fail = false;
      retry.focus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(screen.getByRole('heading', { level: 1, name: 'Synthetic screening' })).toBeVisible();
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('shows a non-owner a not-found heading instead of an empty page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        isQuestions(input)
          ? json(noQuestions)
          : json({ error: { code: 'not_found', message: 'Screening not found' } }, 404),
      ),
    );
    renderDetail();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Screening not found' }),
    ).toBeVisible();
  });

  it('sends a missing screening back to the list, without a retry alert', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input).split('?')[0] ?? '';
        if (path.endsWith('/api/me')) {
          return json({
            user: {
              id: 'u1',
              email: 'mia@mantu.com',
              name: 'Mia',
              role: 'member',
              sections: ['videos', 'shares'],
            },
          });
        }
        return isQuestions(input)
          ? json(noQuestions)
          : json({ error: { code: 'not_found', message: 'Screening not found' } }, 404);
      }),
    );
    renderDetail();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Screening not found' }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to my screenings' })).toHaveAttribute(
      'href',
      '/screenings',
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('expiry toast placement', () => {
  beforeEach(() => {
    clearToasts();
  });

  it('overlays the expiry notice without sitting on the viewers table', async () => {
    let patched = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.startsWith('/api/me')) {
          return json({
            user: { id: 'u1', email: 'staff@example.com', name: 'Synthetic staff', role: 'member' },
          });
        }
        if (url.startsWith('/api/notifications')) return json({ items: [], nextCursor: null });
        if (isQuestions(url)) return json(noQuestions);
        if (url.startsWith('/api/shares/s1') && method === 'PATCH') {
          patched = true;
          return json({ id: 's1', expiresAt: Date.now() + 30 * 86_400_000 });
        }
        if (url.startsWith('/api/shares/s1')) {
          return patched
            ? json(
                { error: { code: 'unavailable', message: 'The screening service is down.' } },
                400,
              )
            : json(detail);
        }
        return json({ items: [], nextCursor: null });
      }),
    );
    renderRoutes(
      [
        {
          element: <AppShell />,
          children: [{ path: '/screenings/:id', element: <ScreeningDetailPage /> }],
        },
      ],
      ['/screenings/s1'],
    );
    const user = userEvent.setup();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Synthetic screening' }),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Extend' }));
    await user.click(screen.getByRole('menuitem', { name: '30 days from now' }));

    const title = await screen.findByText('Expiry updated');
    const notice = title.closest('ol');
    if (!(notice instanceof HTMLElement)) throw new Error('toast list missing');
    // A bottom-fixed toast covered this table. The overlay stays at the top and out of the page flow.
    expect(notice.className).toMatch(/(?:^|\s)fixed(?:\s|$)/);
    expect(notice.className).not.toMatch(/(?:^|\s)bottom-0(?:\s|$)/);
    // F8 focuses this list; `outline-none` hid the global :focus-visible ring.
    expect(notice.className).not.toMatch(/(?:^|\s)outline-none(?:\s|$)/);
    expect(notice.closest('main')).toBeNull();
    const table = screen.getByRole('table', { name: 'Viewers' });
    expect(table).toHaveTextContent('ada@example.com');
    expect(table.contains(notice)).toBe(false);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh this screening.');
    expect(within(notice).getByRole('button', { name: 'Dismiss' })).toBeEnabled();
  });
});

describe('viewer questions', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists open questions first, sends an answer and copies the meeting brief', async () => {
    const answered: { url: string; body: unknown }[] = [];
    const queue: ShareQuestions = {
      items: [
        {
          id: 'q2',
          videoId: null,
          videoTitle: null,
          askedBy: 'ben@buyer.example',
          body: 'Already answered question',
          status: 'resolved',
          answer: 'Yes',
          answeredAt: NOW,
          resolvedAt: NOW,
          createdAt: NOW - 2000,
        },
        {
          id: 'q1',
          videoId: 'v1',
          videoTitle: 'Demo',
          askedBy: 'ana@buyer.example',
          body: 'What does onboarding cost?',
          status: 'open',
          answer: null,
          answeredAt: null,
          resolvedAt: null,
          createdAt: NOW - 1000,
        },
      ],
      truncated: false,
      brief: { open: 1, awaitingConfirmation: 0, resolved: 1, text: 'Meeting brief: Synthetic' },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/answer')) {
          answered.push({ url, body: JSON.parse(String(init?.body)) });
          return json({ id: 'q1', status: 'answered', answeredAt: NOW });
        }
        return isQuestions(url) ? json(queue) : json(detail);
      }),
    );
    const user = userEvent.setup();
    // After setup: user-event installs its own clipboard stub.
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderDetail();

    const list = await screen.findByRole('list', { name: 'Questions' });
    const items = within(list).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('What does onboarding cost?');
    expect(items[0]).toHaveTextContent('Needs an answer · Demo');
    expect(items[1]).toHaveTextContent('Resolved by the viewer');
    expect(within(items[1]!).queryByRole('textbox')).toBeNull();

    await user.type(within(items[0]!).getByRole('textbox', { name: 'Answer' }), 'About 40k');
    await user.click(within(items[0]!).getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(answered).toHaveLength(1));
    expect(answered[0]).toEqual({
      url: '/api/shares/s1/questions/q1/answer',
      body: { answer: 'About 40k', status: 'open' },
    });

    await user.click(screen.getByRole('button', { name: 'Copy meeting brief' }));
    expect(writeText).toHaveBeenCalledWith('Meeting brief: Synthetic');
    expect(await screen.findByText('Meeting brief copied.')).toBeInTheDocument();
  });

  it('keeps the stored answer when the screen still says the question needs one', async () => {
    const posted: { url: string; body: unknown }[] = [];
    const openQueue: ShareQuestions = {
      items: [
        {
          id: 'q1',
          videoId: 'v1',
          videoTitle: 'Demo',
          askedBy: 'buyer@example.test',
          body: 'How many days?',
          status: 'open',
          answer: null,
          answeredAt: null,
          resolvedAt: null,
          createdAt: NOW - 1000,
        },
      ],
      truncated: false,
      brief: { open: 1, awaitingConfirmation: 0, resolved: 0, text: 'Meeting brief: Synthetic' },
    };
    const keptQueue: ShareQuestions = {
      items: [
        {
          ...openQueue.items[0]!,
          status: 'answered',
          answer: 'Kept answer',
          answeredAt: NOW,
        },
      ],
      truncated: false,
      brief: { open: 0, awaitingConfirmation: 1, resolved: 0, text: 'Meeting brief: Synthetic' },
    };
    let answered = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/answer')) {
          posted.push({ url, body: JSON.parse(String(init?.body)) });
          answered = true;
          return json({ error: { code: 'not_found', message: 'No open question to answer' } }, 404);
        }
        if (isQuestions(url)) return json(answered ? keptQueue : openQueue);
        return json(detail);
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    const list = await screen.findByRole('list', { name: 'Questions' });
    const item = within(list).getByRole('listitem');
    await user.type(within(item).getByRole('textbox', { name: 'Answer' }), 'Overwrite');
    await user.click(within(item).getByRole('button', { name: 'Send answer' }));

    expect(
      await screen.findByText(
        'The answer was not saved. The question changed, so the answer on screen is the one that was kept.',
      ),
    ).toBeInTheDocument();
    expect(within(item).getByRole('textbox', { name: 'Change the answer' })).toHaveValue(
      'Kept answer',
    );
    expect(item).toHaveTextContent('Answered, waiting for the viewer');
    expect(screen.queryByText('Answer saved. The viewer sees it in the screening.')).toBeNull();
    expect(posted).toEqual([
      {
        url: '/api/shares/s1/questions/q1/answer',
        body: { answer: 'Overwrite', status: 'open' },
      },
    ]);
  });

  it('announces the revoke date, not the old expiry, on a revoked screening', async () => {
    const revokedAt = NOW;
    const expiresAt = NOW + 86_400_000;
    const revoked: ShareDetail = {
      ...detail,
      share: { ...detail.share, status: 'revoked', revokedAt, expiresAt },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        isQuestions(input) ? json(noQuestions) : json(revoked),
      ),
    );
    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'Synthetic screening' });
    const line = screen.getByText((_, node) => {
      return node?.tagName === 'P' && (node.textContent?.startsWith('Revoked') ?? false);
    });
    expect(line).toHaveTextContent(`on ${formatDate(revokedAt)}`);
    expect(line).not.toHaveTextContent(formatDate(expiresAt));
    expect(line.querySelector('time')).toHaveAttribute(
      'dateTime',
      new Date(revokedAt).toISOString(),
    );
  });
});
