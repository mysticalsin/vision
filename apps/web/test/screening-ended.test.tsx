import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CONSENT_POLICY_VERSION } from '@vision/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScreeningEnded } from '@/routes/viewer/ScreeningEnded';
import { installViewerStorageGuard } from '@/lib/viewer-storage';
import { json, renderWithProviders } from './helpers';

describe('ended screening', () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('clears viewer storage keys after a withdrawal', async () => {
    localStorage.setItem('vision-theme', 'dark');
    localStorage.setItem('vision.uploads', '{}');
    sessionStorage.setItem('vision.watched', '1');
    sessionStorage.setItem('vision.reel', '["seed"]');
    const restore = installViewerStorageGuard();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        if (path.endsWith('/consent') && init?.method === 'POST') {
          return json({ analytics: false, policyVersion: CONSENT_POLICY_VERSION });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ScreeningEnded token="synthetic-ended-token" />);
    await user.click(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(sessionStorage.getItem('vision.watched')).toBeNull());
    expect(sessionStorage.getItem('vision.reel')).toBeNull();
    expect(localStorage.getItem('vision-theme')).toBeNull();
    expect(localStorage.getItem('vision.uploads')).toBeNull();
    restore();
  });

  it('keeps the ended copy when a withdrawal is refused with 410', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({ error: { code: 'gone', message: 'This screening has ended' } }, 410),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ScreeningEnded token="missing-token" />);
    expect(screen.getByRole('heading', { name: 'This screening has ended' })).toBeInTheDocument();
    expect(screen.getByText('Ask the person who shared it for a new link.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Withdraw' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This screening has ended');
    expect(alert).not.toHaveTextContent(/link was not found/i);
    expect(screen.queryByText('Your choice was not saved.')).not.toBeInTheDocument();
  });

  it('offers a withdrawal that uses the post-end consent path', async () => {
    const calls: { method: string; path: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : null;
        calls.push({ method: init?.method ?? 'GET', path, body });
        if (path.endsWith('/consent')) {
          return json({ analytics: false, policyVersion: CONSENT_POLICY_VERSION });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ScreeningEnded token="synthetic-ended-token" />);
    await user.click(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/api/public/s/synthetic-ended-token/consent',
        body: { analytics: false, policyVersion: CONSENT_POLICY_VERSION },
      }),
    );
  });
});
