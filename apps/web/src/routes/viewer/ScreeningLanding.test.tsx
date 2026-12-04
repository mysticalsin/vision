import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, renderWithProviders, stubApi } from '../../../test/helpers';
import { ScreeningLanding } from './ScreeningLanding';

afterEach(() => {
  vi.unstubAllGlobals();
});

const landing = {
  state: 'active' as const,
  sender: { name: 'Ada' },
  title: 'Synthetic screening',
  expiresAt: null,
  access: { limited: false },
};

function renderLanding(itemCount: number) {
  stubApi({
    '/api/public/meta': () =>
      json({ privacyContactEmail: 'privacy@mantu.com', authProvider: 'otp' }),
  });
  renderWithProviders(
    <ScreeningLanding
      token="tok"
      landing={{ ...landing, itemCount }}
      sessionLost={false}
      onVerified={async () => undefined}
    />,
  );
}

describe('anonymous landing when every video is internal', () => {
  it('does not count zero videos or show the email form', async () => {
    renderLanding(0);
    await waitFor(() => {
      expect(screen.queryByText('Loading')).not.toBeInTheDocument();
    });
    expect({
      zeroCount: /0 videos/.test(document.body.textContent ?? ''),
      emailForm: screen.queryByLabelText('Email address') !== null,
    }).toEqual({ zeroCount: false, emailForm: false });
    expect(
      screen.getByRole('heading', { name: 'These videos are no longer available' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Ask Ada for an updated screening.')).toBeInTheDocument();
  });

  it('still asks for an email when a video remains', async () => {
    renderLanding(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Ada shared 1 video with you',
    );
    expect(await screen.findByLabelText('Email address')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send code' })).toBeInTheDocument();
  });
});
