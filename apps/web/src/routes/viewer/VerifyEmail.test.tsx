import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, renderWithProviders, stubApi } from '../../../test/helpers';
import { VerifyEmail } from './VerifyEmail';

const BASE = '/api/public/s/synthetic-token';
const REFUSAL = {
  error: {
    code: 'forbidden',
    message: 'This screening is limited to invited people. Ask the sender for access.',
    details: { reason: 'access_limited' },
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

async function enterEmailAndCode(handlers: Parameters<typeof stubApi>[0]) {
  stubApi({
    '/api/public/meta': () => json({ privacyContactEmail: 'p@example.test' }),
    ...handlers,
  });
  const user = userEvent.setup();
  renderWithProviders(
    <VerifyEmail token="synthetic-token" sender="Sam Seller" onVerified={async () => undefined} />,
  );
  await user.type(await screen.findByLabelText('Email address'), 'dee@elsewhere.example');
  await user.click(screen.getByRole('button', { name: 'Send code' }));
  await screen.findByRole('heading', { name: 'Enter your code' });
  return user;
}

describe('viewer sign-in and the domain lock', () => {
  it('answers a code request without saying whether the address was allowed', async () => {
    await enterEmailAndCode({
      [`${BASE}/otp/request`]: () =>
        json({ ok: true, message: 'If this address is allowed, a code has been sent.' }, 202),
    });
    expect(
      screen.getByText(/If this address is allowed, we.ve sent a 6-digit code to/),
    ).toBeVisible();
    expect(screen.queryByText(/limited|invited/i)).toBeNull();
  });

  it('shows one generic message, naming no lock, when a verified address is refused', async () => {
    const user = await enterEmailAndCode({
      [`${BASE}/otp/request`]: () => json({ ok: true }, 202),
      [`${BASE}/otp/verify`]: () => json(REFUSAL, 403),
    });
    await user.click(screen.getByLabelText('Digit 1 of 6'));
    await user.keyboard('123456');
    const alert = await screen.findByRole('alert');
    await waitFor(() =>
      expect(alert).toHaveTextContent('We could not open this screening for that address'),
    );
    expect(alert).not.toHaveTextContent(/limited|invited|domain|organisation/i);
  });
});
