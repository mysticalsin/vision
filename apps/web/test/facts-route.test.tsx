import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onlineManager } from '@tanstack/react-query';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { PageHeader } from '@/components/shell/PageHeader';
import { epochToDay } from '@/lib/facts';
import { createRoutes } from '@/router';
import { MEMBER, json, renderRoutes, signedInAs, stubApi } from './helpers';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const fact = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  company: 'mantu',
  kind: 'rate_card',
  subject: 'TEST consultant day',
  value: 'EUR 0',
  source: 'The TEST consultant day rate is EUR 0.',
  ownerSection: 'bid.pricing',
  verifiedAt: null,
  reviewDueAt: 1_600_000_000_000,
  overdue: true,
  updatedAt: 1_700_000_000_000,
};

afterEach(() => {
  onlineManager.setOnline(true);
});

describe('company facts screen', () => {
  it('shows an empty register and one New fact action', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.pricing'] }),
      '/api/bids/facts': () => json({ facts: [] }),
      '/api/bids/facts/overdue': () => json({ facts: [] }),
    });
    renderRoutes(createRoutes, ['/bids/facts']);
    expect(await screen.findByRole('heading', { name: 'Company facts' })).toBeInTheDocument();
    expect(await screen.findByText('No company facts')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'New fact' })).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Overdue' })).not.toBeInTheDocument();
  });

  it('lists an overdue fact for its owner', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.pricing'] }),
      '/api/bids/facts': () => json({ facts: [fact] }),
      '/api/bids/facts/overdue': () => json({ facts: [fact] }),
    });
    renderRoutes(createRoutes, ['/bids/facts']);
    expect(await screen.findByRole('heading', { name: 'Overdue' })).toBeInTheDocument();
    expect(screen.getAllByText('TEST consultant day').length).toBeGreaterThan(0);
  });

  it('keeps the register on screen when a review date cannot be formatted', async () => {
    expect(() => epochToDay(9e15)).not.toThrow();
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.pricing'] }),
      '/api/bids/facts': () =>
        json({ facts: [{ ...fact, reviewDueAt: 9e15, subject: 'TEST legal name' }] }),
      '/api/bids/facts/overdue': () => json({ facts: [] }),
    });
    renderRoutes(createRoutes, ['/bids/facts']);
    expect(await screen.findByText('TEST legal name')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'This page could not load' }),
    ).not.toBeInTheDocument();
  });

  it('wraps a 200-character subject that has no spaces', () => {
    const title = 'A'.repeat(200);
    renderRoutes(() => [{ path: '/', element: <PageHeader title={title} /> }], ['/']);
    const heading = screen.getByRole('heading', { name: title });
    expect(heading.className).toMatch(/break-words/);
  });

  it('limits subject, value and source to the server maximum', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.qualify'] }),
    });
    renderRoutes(createRoutes, ['/bids/facts/new']);
    expect(await screen.findByLabelText('Subject')).toHaveAttribute('maxLength', '200');
    expect(screen.getByLabelText('Value')).toHaveAttribute('maxLength', '500');
    expect(screen.getByLabelText('Source')).toHaveAttribute('maxLength', '8000');
  });

  it('an offline save shows a failure instead of spinning', async () => {
    const user = userEvent.setup();
    const fetchMock = stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.qualify', 'platform.admin'] }),
      '/api/bids/facts/fact-1': () => json({ fact, revisions: [] }),
    });
    renderRoutes(createRoutes, ['/bids/facts/fact-1']);
    expect(await screen.findByRole('heading', { name: 'TEST consultant day' })).toBeInTheDocument();
    fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch');
    });
    onlineManager.setOnline(false);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert', {}, { timeout: 1000 })).toHaveTextContent(
      /connection/i,
    );
    expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-busy');
  });

  it('keeps an overdue fact out of the register until that list arrives', async () => {
    let release: (value: Response) => void = () => {};
    const overdue = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let listed = false;
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.pricing'] }),
      '/api/bids/facts': () => {
        listed = true;
        return json({
          facts: [fact, { ...fact, id: '01ARZ3NDEKTSV4RRFFQ69G5FAW', subject: 'TEST live rate' }],
        });
      },
      '/api/bids/facts/overdue': () => overdue,
    });
    renderRoutes(createRoutes, ['/bids/facts']);
    expect(await screen.findByText('Loading')).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
    });
    expect(listed).toBe(true);
    expect(screen.queryByRole('link', { name: 'TEST consultant day' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'TEST live rate' })).not.toBeInTheDocument();
    await act(async () => {
      release(json({ facts: [fact] }));
      await overdue;
    });
    expect(await screen.findByRole('heading', { name: 'Overdue' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'TEST consultant day' })).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: 'TEST live rate' })).toHaveLength(1);
  });

  it('lists an overdue fact once', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.pricing'] }),
      '/api/bids/facts': () => json({ facts: [fact] }),
      '/api/bids/facts/overdue': () => json({ facts: [fact] }),
    });
    renderRoutes(createRoutes, ['/bids/facts']);
    expect(await screen.findByRole('heading', { name: 'Overdue' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'TEST consultant day' })).toHaveLength(1);
  });

  it('labels verification and marks an overdue fact', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.qualify', 'platform.admin'] }),
      '/api/bids/facts/fact-1': () =>
        json({
          fact,
          revisions: [
            {
              previousValue: 'EUR 0',
              changedAt: 1_700_000_000_000,
              changedBy: { id: '01B', email: 'ada@mantu.com' },
            },
          ],
        }),
    });
    renderRoutes(createRoutes, ['/bids/facts/fact-1']);
    expect(await screen.findByText(/Verified/)).toBeInTheDocument();
    expect(screen.getByText('Overdue')).toBeInTheDocument();
    expect(screen.getByText(/Previous value/)).toBeInTheDocument();
    expect(screen.getByText(/Changed by/)).toBeInTheDocument();
  });

  it('gives a fact load error a heading and a way back', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.qualify'] }),
      '/api/bids/facts/fact-1': () =>
        json({ error: { code: 'not_found', message: 'Not found' } }, 404),
    });
    renderRoutes(createRoutes, ['/bids/facts/fact-1']);
    expect(await screen.findByRole('heading', { name: 'Not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to company facts' })).toHaveAttribute(
      'href',
      '/bids/facts',
    );
    expect(screen.getAllByText('Not found')).toHaveLength(1);
  });

  it('distinguishes not found from no access', async () => {
    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.qualify'] }),
      '/api/bids/facts': () => json({ error: { code: 'not_found', message: 'Not found' } }, 404),
      '/api/bids/facts/overdue': () => json({ facts: [] }),
    });
    const missingView = renderRoutes(createRoutes, ['/bids/facts']);
    const missing = await screen.findByRole('alert');
    expect(missing).toHaveTextContent('Not found');
    expect(missing).not.toHaveTextContent('Could not load');
    missingView.unmount();

    stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.qualify'] }),
      '/api/bids/facts/fact-1': () =>
        json({ error: { code: 'forbidden', message: 'Forbidden' } }, 403),
    });
    renderRoutes(createRoutes, ['/bids/facts/fact-1']);
    const refused = await screen.findByRole('heading', {
      name: 'You do not have access to do that.',
    });
    expect(refused).toBeInTheDocument();
    expect(screen.getAllByText('You do not have access to do that.')).toHaveLength(1);
    expect(screen.queryByText('Forbidden')).not.toBeInTheDocument();
  });

  it('hides a raw server failure', async () => {
    const user = userEvent.setup();
    const raw = 'SQLITE_ERROR: database disk image is malformed';
    const fetchMock = stubApi({
      ...signedInAs({ ...MEMBER, sections: ['bid', 'bid.qualify', 'platform.admin'] }),
      '/api/bids/facts/fact-1': () => json({ fact, revisions: [] }),
    });
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return json({ error: { code: 'internal', message: raw } }, 500);
      }
      const result = original ? await original(input) : undefined;
      return result ?? json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    }) as (input: RequestInfo | URL) => Promise<Response>);
    renderRoutes(createRoutes, ['/bids/facts/fact-1']);
    expect(await screen.findByRole('heading', { name: 'TEST consultant day' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not save. Try again.');
    expect(screen.queryByText(raw)).not.toBeInTheDocument();
  });

  it('does not say Proposal Studio, name a host, or say demo or beta', () => {
    const files = ['src/routes/facts.tsx', 'src/routes/fact-new.tsx', 'src/routes/fact.tsx'];
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8');
      expect(text).not.toMatch(/Proposal Studio/);
      expect(text).not.toMatch(/Cloudflare/);
      expect(text).not.toMatch(/\bdemo\b/i);
      expect(text).not.toMatch(/\bbeta\b/i);
    }
  });
});
