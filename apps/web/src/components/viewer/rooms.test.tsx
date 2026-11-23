import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyticsAllowed, CONSENT_POLICY_VERSION } from '@vision/core';
import { analyticsOn, type ReelItem, type ViewerQuestion } from '@/lib/viewer';
import { json, renderWithProviders } from '../../../test/helpers';
import { ConsentChoice } from './ConsentChoice';
import { QuestionsPanel } from './QuestionsPanel';

const TOKEN = 'synthetic-token';
const BASE = `/api/public/s/${TOKEN}`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('analyticsOn', () => {
  it('reports only when consent is not required or was given', () => {
    expect(analyticsOn(undefined)).toBe(true);
    expect(analyticsOn({ required: false, analytics: null, policyVersion: 'v' })).toBe(true);
    expect(analyticsOn({ required: true, analytics: null, policyVersion: 'v' })).toBe(false);
    expect(analyticsOn({ required: true, analytics: false, policyVersion: 'v' })).toBe(false);
    expect(analyticsOn({ required: true, analytics: true, policyVersion: 'v' })).toBe(true);
  });

  it('lets the client report an older policy the server still refuses', () => {
    const older = {
      required: true as const,
      analytics: true as const,
      policyVersion: 'viewer-analytics-v0',
    };
    expect(analyticsOn(older)).toBe(true);
    expect(analyticsAllowed({ analytics: true, policyVersion: older.policyVersion })).toBe(false);
    expect(analyticsAllowed({ analytics: true, policyVersion: CONSENT_POLICY_VERSION })).toBe(true);
    expect(analyticsAllowed(null)).toBe(false);
    expect(analyticsAllowed({ analytics: false, policyVersion: CONSENT_POLICY_VERSION })).toBe(
      false,
    );
  });
});

describe('ConsentChoice', () => {
  it('offers two equal choices, nothing pre-selected, and records the one picked', async () => {
    const posted: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        posted.push(JSON.parse(String(init?.body)));
        return json({ analytics: false, policyVersion: 'viewer-analytics-v1' });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(
      <ConsentChoice
        token={TOKEN}
        senderName="Sam Seller"
        consent={{ required: true, analytics: null, policyVersion: 'viewer-analytics-v1' }}
      />,
    );
    const region = screen.getByRole('region', { name: 'Share how you watch?' });
    const no = within(region).getByRole('button', { name: 'No, thanks' });
    const yes = within(region).getByRole('button', { name: 'Allow' });
    expect(no.className).toBe(yes.className);
    expect(region).toHaveTextContent('you can still watch every video and ask questions');
    expect(region).toHaveTextContent('You can withdraw this at any time.');
    await user.click(no);
    await waitFor(() =>
      expect(posted).toEqual([{ analytics: false, policyVersion: 'viewer-analytics-v1' }]),
    );
  });

  it('shows nothing when consent is not required', () => {
    const { container } = renderWithProviders(
      <ConsentChoice
        token={TOKEN}
        senderName="S"
        consent={{ required: false, analytics: null, policyVersion: 'v' }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('keeps a one-click way to withdraw or allow again, with no extra copy', async () => {
    const posted: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        posted.push(JSON.parse(String(init?.body)));
        const body = posted.at(-1) as { analytics: boolean };
        return json({ analytics: body.analytics, policyVersion: 'viewer-analytics-v1' });
      }),
    );
    const user = userEvent.setup();
    const allowed = renderWithProviders(
      <ConsentChoice
        token={TOKEN}
        senderName="Sam Seller"
        consent={{ required: true, analytics: true, policyVersion: 'viewer-analytics-v1' }}
      />,
    );
    expect(screen.queryByRole('region', { name: 'Share how you watch?' })).toBeNull();
    expect(screen.queryByText(/you can still watch/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Withdraw' }));
    allowed.unmount();
    renderWithProviders(
      <ConsentChoice
        token={TOKEN}
        senderName="Sam Seller"
        consent={{ required: true, analytics: false, policyVersion: 'viewer-analytics-v1' }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() =>
      expect(posted).toEqual([
        { analytics: false, policyVersion: 'viewer-analytics-v1' },
        { analytics: true, policyVersion: 'viewer-analytics-v1' },
      ]),
    );
  });
});

describe('QuestionsPanel', () => {
  const current: ReelItem = {
    videoId: '01HF7YAT00XGEFAPARK2N9392K',
    title: 'Synthetic story',
    durationMs: 60_000,
    posterUrl: null,
    chapters: [],
    available: true,
  };
  const answered: ViewerQuestion = {
    id: 'q1',
    videoId: null,
    videoTitle: null,
    body: 'Earlier question',
    status: 'answered',
    answer: 'Here is the answer',
    answeredAt: Date.UTC(2026, 10, 3),
    resolvedAt: null,
    createdAt: Date.UTC(2026, 10, 2),
  };

  it('asks about the current video, lists the answers and lets the viewer confirm one', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ url, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
        if (method === 'GET') return json({ items: [answered] });
        if (url.endsWith('/resolve')) return json({ id: 'q1', status: 'resolved' });
        return json({ id: 'q2' }, 201);
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<QuestionsPanel token={TOKEN} current={current} />);

    const list = await screen.findByRole('list', { name: 'Your questions' });
    expect(list).toHaveTextContent('Here is the answer');
    expect(screen.getByText(/Only you and the people who shared/)).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Your question' }), '  Pricing?  ');
    expect(screen.getByRole('checkbox', { name: 'About “Synthetic story”' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Send question' }));
    expect(await screen.findByText(/Question sent/)).toBeInTheDocument();
    expect(calls).toContainEqual({
      url: `${BASE}/questions`,
      method: 'POST',
      body: { body: 'Pricing?', videoId: current.videoId },
    });

    await user.click(screen.getByRole('button', { name: 'This answers my question' }));
    await waitFor(() =>
      expect(calls).toContainEqual({ url: `${BASE}/questions/q1/resolve`, method: 'POST' }),
    );
  });
});
