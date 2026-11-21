import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { json, renderWithProviders, stubApi } from '../../../../test/helpers';
import { AiTab } from './AiTab';
import { RoomPolicyTab } from './RoomPolicyTab';

const loaded = {
  retentionMonths: 24,
  rightsGate: 'off' as const,
  aiProvider: 'workers-ai',
};

function stubSettings(fail: { current: boolean }, calls: { n: number }) {
  return stubApi({
    '/api/admin/settings': () => {
      calls.n += 1;
      return fail.current
        ? json({ error: { code: 'internal', message: 'Something went wrong. Try again.' } }, 500)
        : json(loaded);
    },
  });
}

async function failedRead(title: string) {
  const alert = await screen.findByRole('alert', {}, { timeout: 10_000 });
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(alert).toHaveTextContent(title);
  expect(alert).toHaveTextContent('Check your connection, then try again.');
  expect(alert.querySelector('.vx-skeleton')).toBeNull();
  expect(document.body.querySelector('.vx-skeleton')).toBeNull();
  return alert;
}

describe('settings when the read returns 500', () => {
  it('shows one alert and refetches the AI provider', async () => {
    const fail = { current: true };
    const calls = { n: 0 };
    stubSettings(fail, calls);
    const user = userEvent.setup();
    renderWithProviders(<AiTab />);

    const alert = await failedRead('The AI provider could not be loaded');
    const before = calls.n;
    fail.current = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(calls.n).toBeGreaterThan(before));
    expect(await screen.findByText('Workers AI')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent ?? '').not.toMatch(/cloudflare|demo|beta/i);
  }, 15_000);

  it('shows one alert and refetches screening rooms', async () => {
    const fail = { current: true };
    const calls = { n: 0 };
    stubSettings(fail, calls);
    const user = userEvent.setup();
    renderWithProviders(<RoomPolicyTab />);

    const alert = await failedRead('The screening rooms could not be loaded');
    const before = calls.n;
    fail.current = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(calls.n).toBeGreaterThan(before));
    expect(await screen.findByRole('button', { name: 'Save policy' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent ?? '').not.toMatch(/cloudflare|demo|beta/i);
  }, 15_000);
});
