import { landingDocumentSentence } from '@vision/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, json } from '../../../test/helpers';
import { LandingStudio } from './LandingStudio';

// jsdom has no ResizeObserver, which Radix's checkbox measures with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

function renderStudio() {
  return renderWithProviders(
    <MemoryRouter>
      <LandingStudio />
    </MemoryRouter>,
  );
}

describe('landing page studio', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/landing-pages/amaris/shares' && method === 'POST') {
          return json({ url: 'http://localhost:8787/d/amaris-document' }, 201);
        }
        if (path.endsWith('/shares') && method === 'GET') return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
  });

  it('generates a page from the customer context', async () => {
    const user = userEvent.setup();
    const note = 'The warehouse lead wants this film before the review.';
    renderStudio();
    const form = screen.getByRole('region', { name: 'Generate a page' });
    expect(within(form).queryByRole('option', { name: 'Montu' })).not.toBeInTheDocument();
    expect(within(form).getByLabelText('Customer')).toHaveValue('mantu');
    await user.type(within(form).getByLabelText('Customer context'), note);
    await user.click(within(form).getByRole('button', { name: 'Generate the page' }));
    const generated = await screen.findByRole('region', { name: 'Generated page' });
    expect(generated).toHaveTextContent(note);
    expect(generated.querySelector('video')).toHaveAttribute('src', '/landings/mantu.mp4');
    expect(within(generated).getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
    expect(screen.getByText('Page generated for Mantu.')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Open Montu' })).not.toBeInTheDocument();
  });

  it('shows public landing pages and a document link as two parts', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderStudio();

    const landing = screen.getByRole('region', { name: 'Landing pages' });
    const documents = screen.getByRole('region', { name: 'Documents send' });

    expect(within(landing).getByRole('link', { name: 'Open Amaris' })).toHaveAttribute(
      'href',
      '/for/amaris',
    );
    expect(within(landing).getByRole('link', { name: 'Open Mantu' })).toHaveAttribute(
      'href',
      '/for/mantu',
    );
    expect(within(landing).queryByRole('link', { name: 'Open Montu' })).not.toBeInTheDocument();
    expect(within(documents).getByRole('button', { name: 'Create the Mantu link' })).toBeVisible();
    expect(
      within(documents).queryByRole('button', { name: 'Create the Montu link' }),
    ).not.toBeInTheDocument();
    expect(
      within(landing).getAllByText('Public. A visitor opens this with no sign-in.'),
    ).toHaveLength(2);
    expect(within(landing).queryByRole('link', { name: 'PowerPoint' })).not.toBeInTheDocument();
    expect(within(landing).queryByLabelText('Recipients')).not.toBeInTheDocument();

    const intro = within(documents).getByText(
      'Nothing is emailed. Download and watermark start off.',
      { exact: false },
    );
    expect(intro).toBeVisible();
    expect(intro).toHaveTextContent(landingDocumentSentence());
    expect(within(documents).getAllByRole('link', { name: /PowerPoint/ })).toHaveLength(2);
    expect(within(documents).getAllByRole('link', { name: /Word proposal/ })).toHaveLength(2);
    expect(within(documents).getAllByRole('link', { name: /Plain text/ })).toHaveLength(2);
    expect(within(documents).queryByRole('link', { name: 'Open Amaris' })).not.toBeInTheDocument();

    await user.type(within(documents).getByLabelText('Amaris Recipients'), 'ada@example.com');
    await user.click(within(documents).getByRole('button', { name: 'Create the Amaris link' }));

    const field = await within(documents).findByLabelText('Amaris Document link');
    expect(field).toHaveValue('http://localhost:8787/d/amaris-document');
    await user.click(within(documents).getByRole('button', { name: 'Copy the Amaris link' }));
    expect(writeText).toHaveBeenCalledWith('http://localhost:8787/d/amaris-document');
    expect(within(documents).getByRole('button', { name: 'Copied' })).toBeVisible();
  });

  it('names each document file for its customer', () => {
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    expect(within(documents).getByRole('link', { name: 'Amaris PowerPoint' })).toHaveAttribute(
      'href',
      '/api/landing-pages/amaris/pptx',
    );
    expect(within(documents).getByRole('link', { name: 'Mantu PowerPoint' })).toHaveAttribute(
      'href',
      '/api/landing-pages/mantu/pptx',
    );
    expect(within(documents).getByRole('link', { name: 'Amaris Word proposal' })).toHaveAttribute(
      'href',
      '/api/landing-pages/amaris/docx',
    );
    expect(within(documents).getByRole('link', { name: 'Mantu Plain text' })).toHaveAttribute(
      'href',
      '/api/landing-pages/mantu/txt',
    );
    expect(within(documents).getByRole('link', { name: 'Amaris Pack' })).toHaveAttribute(
      'href',
      '/api/landing-pages/amaris/pack',
    );
    expect(within(documents).getByRole('link', { name: 'Mantu Pack' })).toHaveAttribute(
      'href',
      '/api/landing-pages/mantu/pack',
    );
    expect(
      within(documents).queryByRole('link', { name: 'Montu PowerPoint' }),
    ).not.toBeInTheDocument();
  });

  it('runs the factory from the studio and keeps the pipeline off the page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/pack') && method === 'GET') {
          return json({
            passed: true,
            page: { name: path.includes('mantu') ? 'Mantu' : 'Amaris' },
          });
        }
        if (path.endsWith('/shares') && method === 'GET') return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const landing = screen.getByRole('region', { name: 'Landing pages' });
    expect(await within(landing).findAllByText('The page is ready.')).toHaveLength(2);
    expect(landing).not.toHaveTextContent('Art Director');
    expect(landing).not.toHaveTextContent('Visual Critic');
    expect(landing).not.toHaveTextContent('UX Architect');
    expect(landing).not.toHaveTextContent('Frontend Builder');
  });

  it('saves a model key without showing it again', async () => {
    const secret = 'test-anthropic-key-value';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/model-key') && method === 'PUT') return json({ saved: true });
        if (path.endsWith('/model-key')) return json({ saved: false });
        if (path.endsWith('/pack') && method === 'GET') return json({ passed: true });
        if (path.endsWith('/shares') && method === 'GET') return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    const user = userEvent.setup();
    renderStudio();
    const landing = screen.getByRole('region', { name: 'Landing pages' });
    expect(await within(landing).findByText('No Anthropic key is saved.')).toBeVisible();
    await user.type(within(landing).getByLabelText('Anthropic key'), secret);
    await user.click(within(landing).getByRole('button', { name: 'Save key' }));
    expect(await within(landing).findByText('An Anthropic key is saved.')).toBeVisible();
    expect(landing).not.toHaveTextContent(secret);
    expect(within(landing).getByLabelText('Anthropic key')).toHaveValue('');
  });

  it('names each studio field for its customer', () => {
    renderStudio();
    const landing = screen.getByRole('region', { name: 'Landing pages' });
    const documents = screen.getByRole('region', { name: 'Documents send' });
    expect(within(landing).getByLabelText('Amaris Chosen video')).toBeVisible();
    expect(within(landing).getByLabelText('Mantu Chosen video')).toBeVisible();
    expect(within(landing).getByRole('checkbox', { name: 'Amaris Anonymized' })).toBeVisible();
    expect(within(landing).getByRole('checkbox', { name: 'Mantu Anonymized' })).toBeVisible();
    expect(
      within(landing).queryByRole('checkbox', { name: 'Montu Anonymized' }),
    ).not.toBeInTheDocument();
    expect(within(documents).getByLabelText('Amaris Recipients')).toBeVisible();
    expect(within(documents).getByLabelText('Mantu Recipients')).toBeVisible();
    expect(within(documents).getByLabelText('Amaris Expiry')).toBeVisible();
    expect(within(documents).getByLabelText('Mantu Expiry')).toBeVisible();
    expect(within(documents).getByLabelText('Amaris Password')).toBeVisible();
    expect(within(documents).getByLabelText('Mantu Password')).toBeVisible();
    expect(within(documents).getByRole('checkbox', { name: 'Amaris Download' })).toBeVisible();
    expect(within(documents).getByRole('checkbox', { name: 'Mantu Download' })).toBeVisible();
    expect(within(documents).getByRole('checkbox', { name: 'Amaris Watermark' })).toBeVisible();
    expect(within(documents).getByRole('checkbox', { name: 'Mantu Watermark' })).toBeVisible();
    expect(
      within(documents).queryByRole('checkbox', { name: 'Montu Download' }),
    ).not.toBeInTheDocument();
  });

  it('plays the film staff pick from the list', async () => {
    const user = userEvent.setup();
    renderStudio();
    const landing = screen.getByRole('region', { name: 'Landing pages' });
    const choice = within(landing).getByLabelText('Mantu Choose a film');
    expect(within(choice).getAllByRole('option').length).toBeGreaterThan(2);
    await user.selectOptions(choice, '/landings/amaris.mp4');
    expect(within(landing).getByLabelText('Mantu Chosen video')).toHaveValue(
      '/landings/amaris.mp4',
    );
    expect(within(landing).getByRole('link', { name: 'Open Mantu' })).toHaveAttribute(
      'href',
      '/for/mantu?film=%2Flandings%2Famaris.mp4',
    );
    await user.selectOptions(choice, '');
    expect(within(landing).getByRole('link', { name: 'Open Mantu' })).toHaveAttribute(
      'href',
      '/for/mantu',
    );
  });

  it('does not create a link when the chosen film cannot be used', async () => {
    const user = userEvent.setup();
    renderStudio();
    const landing = screen.getByRole('region', { name: 'Landing pages' });
    const documents = screen.getByRole('region', { name: 'Documents send' });
    await user.type(within(landing).getByLabelText('Amaris Chosen video'), 'javascript:alert(1)');
    expect(within(landing).getByRole('alert')).toHaveTextContent('That film cannot be used.');
    await user.type(within(documents).getByLabelText('Amaris Recipients'), 'ada@example.com');
    await user.click(within(documents).getByRole('button', { name: 'Create the Amaris link' }));
    expect(within(documents).getByRole('alert')).toHaveTextContent('That film cannot be used.');
    expect(within(documents).queryByLabelText('Amaris Document link')).not.toBeInTheDocument();
  });

  it('clears the document link when that share is revoked', async () => {
    const user = userEvent.setup();
    let revoked = false;
    const share = {
      id: 'share-ada',
      expiresAt: Date.UTC(2026, 11, 5),
      revokedAt: null as number | null,
      downloadAllowed: false,
      watermarkEnabled: false,
      anonymized: false,
      recipients: ['ada@example.com'],
      opens: 1,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/landing-pages/shares/share-ada/link' && method === 'GET') {
          return json({ url: 'http://localhost:8787/d/amaris-document' });
        }
        if (path === '/api/landing-pages/shares/share-ada/revoke' && method === 'POST') {
          revoked = true;
          return json({ ok: true });
        }
        if (path.endsWith('/shares') && method === 'GET') {
          return json({
            shares: path.includes('/amaris/')
              ? [{ ...share, revokedAt: revoked ? Date.UTC(2026, 10, 28) : null }]
              : [],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    await user.click(
      await within(documents).findByRole('button', {
        name: 'Show the Amaris link for ada@example.com',
      }),
    );
    expect(await within(documents).findByLabelText('Amaris Document link')).toHaveValue(
      'http://localhost:8787/d/amaris-document',
    );
    await user.click(
      within(documents).getByRole('button', { name: 'Revoke the Amaris link for ada@example.com' }),
    );
    await waitFor(() => {
      expect(within(documents).queryByLabelText('Amaris Document link')).not.toBeInTheDocument();
    });
    expect(within(documents).getByText(/Revoked/)).toBeVisible();
  });

  it('clears the show error when the link loads', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    const share = {
      id: 'share-ada',
      expiresAt: Date.UTC(2026, 11, 5),
      revokedAt: null,
      downloadAllowed: false,
      watermarkEnabled: false,
      anonymized: false,
      recipients: ['ada@example.com'],
      opens: 1,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/landing-pages/shares/share-ada/link' && method === 'GET') {
          attempts += 1;
          if (attempts === 1) {
            return json({ error: { code: 'internal', message: 'Not found' } }, 500);
          }
          return json({ url: 'http://localhost:8787/d/amaris-document' });
        }
        if (path.endsWith('/shares') && method === 'GET') {
          return json({ shares: path.includes('/amaris/') ? [share] : [] });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    const show = await within(documents).findByRole('button', {
      name: 'Show the Amaris link for ada@example.com',
    });
    await user.click(show);
    expect(await within(documents).findByRole('alert')).toHaveTextContent(
      'Could not show the link',
    );
    await user.click(show);
    expect(await within(documents).findByLabelText('Amaris Document link')).toHaveValue(
      'http://localhost:8787/d/amaris-document',
    );
    expect(within(documents).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('stops saying copied when a different document link is shown', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const share = (id: string, email: string) => ({
      id,
      expiresAt: Date.UTC(2026, 11, 5),
      revokedAt: null,
      downloadAllowed: false,
      watermarkEnabled: false,
      anonymized: false,
      recipients: [email],
      opens: 1,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/landing-pages/shares/share-ada/link' && method === 'GET') {
          return json({ url: 'http://localhost:8787/d/amaris-ada' });
        }
        if (path === '/api/landing-pages/shares/share-bea/link' && method === 'GET') {
          return json({ url: 'http://localhost:8787/d/amaris-bea' });
        }
        if (path.endsWith('/shares') && method === 'GET') {
          return json({
            shares: path.includes('/amaris/')
              ? [share('share-ada', 'ada@example.com'), share('share-bea', 'bea@example.com')]
              : [],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    const shows = await within(documents).findAllByRole('button', {
      name: /Show the Amaris link for /,
    });
    await user.click(shows[0]!);
    expect(await within(documents).findByLabelText('Amaris Document link')).toHaveValue(
      'http://localhost:8787/d/amaris-ada',
    );
    await user.click(within(documents).getByRole('button', { name: 'Copy the Amaris link' }));
    expect(within(documents).getByRole('button', { name: 'Copied' })).toBeVisible();
    await user.click(shows[1]!);
    await waitFor(() => {
      expect(within(documents).getByLabelText('Amaris Document link')).toHaveValue(
        'http://localhost:8787/d/amaris-bea',
      );
    });
    expect(within(documents).getByRole('button', { name: 'Copy the Amaris link' })).toBeVisible();
    expect(within(documents).queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument();
  });

  it('names each share action for its recipient', async () => {
    const share = (id: string, email: string) => ({
      id,
      expiresAt: Date.UTC(2026, 11, 5),
      revokedAt: null,
      downloadAllowed: false,
      watermarkEnabled: false,
      anonymized: false,
      recipients: [email],
      opens: 1,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'GET') {
          return json({
            shares: path.includes('/amaris/')
              ? [share('share-ada', 'ada@example.com'), share('share-bea', 'bea@example.com')]
              : [],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    expect(
      await within(documents).findByRole('button', {
        name: 'Show the Amaris link for ada@example.com',
      }),
    ).toBeVisible();
    expect(
      within(documents).getByRole('button', { name: 'Show the Amaris link for bea@example.com' }),
    ).toBeVisible();
    expect(
      within(documents).getByRole('button', { name: 'Revoke the Amaris link for ada@example.com' }),
    ).toBeVisible();
    expect(
      within(documents).getByRole('button', { name: 'Revoke the Amaris link for bea@example.com' }),
    ).toBeVisible();
  });

  it('marks the chosen video invalid when the film cannot be used', async () => {
    const user = userEvent.setup();
    renderStudio();
    const landing = screen.getByRole('region', { name: 'Landing pages' });
    const film = within(landing).getByLabelText('Amaris Chosen video');
    expect(film).not.toHaveAttribute('aria-invalid', 'true');
    await user.type(film, 'javascript:alert(1)');
    expect(film).toHaveAttribute('aria-invalid', 'true');
    expect(film).toHaveAccessibleDescription(/That film cannot be used/);
    await user.clear(film);
    expect(film).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('shows the film a share will play as text', async () => {
    const film = 'https://cdn.example/chosen.mp4';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'GET') {
          return json({
            shares: path.includes('/amaris/')
              ? [
                  {
                    id: 'share-ada',
                    expiresAt: Date.UTC(2026, 11, 5),
                    revokedAt: null,
                    downloadAllowed: false,
                    watermarkEnabled: false,
                    anonymized: false,
                    recipients: ['ada@example.com'],
                    opens: 1,
                    film,
                  },
                ]
              : [],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    expect(await within(documents).findByText(film)).toBeVisible();
    expect(within(documents).queryByRole('link', { name: film })).not.toBeInTheDocument();
    expect(within(documents).queryByText('Local sample')).not.toBeInTheDocument();
  });

  it('says when a share keeps the local sample', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'GET') {
          return json({
            shares: path.includes('/amaris/')
              ? [
                  {
                    id: 'share-ada',
                    expiresAt: Date.UTC(2026, 11, 5),
                    revokedAt: null,
                    downloadAllowed: false,
                    watermarkEnabled: false,
                    anonymized: false,
                    recipients: ['ada@example.com'],
                    opens: 1,
                    film: null,
                  },
                ]
              : [],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    expect(await within(documents).findByText('Local sample')).toBeVisible();
  });

  it('says when a share has a password', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'GET') {
          const locked = path.includes('/amaris/');
          return json({
            shares: [
              {
                id: locked ? 'share-locked' : 'share-open',
                expiresAt: Date.UTC(2026, 11, 5),
                revokedAt: null,
                downloadAllowed: false,
                watermarkEnabled: false,
                anonymized: false,
                recipients: [locked ? 'ada@example.com' : 'bea@example.com'],
                opens: 0,
                film: null,
                password: locked,
              },
            ],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    const items = await within(documents).findAllByRole('listitem');
    const locked = items.find((item) => within(item).queryByText('ada@example.com'));
    const open = items.find((item) => within(item).queryByText('bea@example.com'));
    expect(locked).toHaveTextContent('Password');
    expect(open).not.toHaveTextContent('Password');
  });

  it('does not create a second link while the first is still going', async () => {
    const user = userEvent.setup();
    let posts = 0;
    let release: (value: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'POST') {
          posts += 1;
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        if (path.endsWith('/shares') && method === 'GET') return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    await user.type(within(documents).getByLabelText('Amaris Recipients'), 'ada@example.com');
    const create = within(documents).getByRole('button', { name: 'Create the Amaris link' });
    await user.click(create);
    if (!create.hasAttribute('disabled')) await user.click(create);
    expect(posts).toBe(1);
    expect(create).toBeDisabled();
    release(json({ url: 'http://localhost:8787/d/amaris-document' }, 201));
    expect(await within(documents).findByLabelText('Amaris Document link')).toHaveValue(
      'http://localhost:8787/d/amaris-document',
    );
  });

  it('does not create a link when the password is too short', async () => {
    const user = userEvent.setup();
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'POST') {
          posts += 1;
          return json({ url: 'http://localhost:8787/d/amaris-document' }, 201);
        }
        if (path.endsWith('/shares') && method === 'GET') return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    const password = within(documents).getByLabelText('Amaris Password');
    expect(password).not.toHaveAttribute('aria-invalid', 'true');
    await user.type(within(documents).getByLabelText('Amaris Recipients'), 'ada@example.com');
    await user.type(password, 'short');
    expect(password).toHaveAttribute('aria-invalid', 'true');
    await user.click(within(documents).getByRole('button', { name: 'Create the Amaris link' }));
    expect(posts).toBe(0);
    expect(within(documents).getByRole('alert')).toHaveTextContent(
      'Use 8 to 200 characters, or leave the password empty.',
    );
    expect(within(documents).queryByLabelText('Amaris Document link')).not.toBeInTheDocument();
    await user.clear(password);
    expect(password).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('does not create a link for an asset path on an anonymized page', async () => {
    const user = userEvent.setup();
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'POST') {
          posts += 1;
          return json({ url: 'http://localhost:8787/d/amaris-document' }, 201);
        }
        if (path.endsWith('/shares') && method === 'GET') return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const landing = screen.getByRole('region', { name: 'Landing pages' });
    const documents = screen.getByRole('region', { name: 'Documents send' });
    const film = within(landing).getByLabelText('Amaris Chosen video');
    await user.click(within(landing).getByRole('checkbox', { name: 'Amaris Anonymized' }));
    await user.type(film, '/landings/extra.mp4');
    expect(film).toHaveAttribute('aria-invalid', 'true');
    expect(within(landing).getByRole('alert')).toHaveTextContent(
      'An anonymized page cannot use a Vision asset path.',
    );
    expect(within(landing).getByRole('link', { name: 'Open Amaris' })).toHaveAttribute(
      'href',
      '/for/amaris?anon=1',
    );
    expect(within(documents).getByRole('link', { name: 'Amaris PowerPoint' })).toHaveAttribute(
      'href',
      '/api/landing-pages/amaris/pptx?anon=1',
    );
    await user.type(within(documents).getByLabelText('Amaris Recipients'), 'ada@example.com');
    await user.click(within(documents).getByRole('button', { name: 'Create the Amaris link' }));
    expect(posts).toBe(0);
    expect(within(documents).queryByLabelText('Amaris Document link')).not.toBeInTheDocument();
    await user.click(within(landing).getByRole('checkbox', { name: 'Amaris Anonymized' }));
    expect(film).not.toHaveAttribute('aria-invalid', 'true');
    expect(within(landing).getByRole('link', { name: 'Open Amaris' })).toHaveAttribute(
      'href',
      '/for/amaris?film=%2Flandings%2Fextra.mp4',
    );
  });

  it('does not open an anonymized page on a film that names the customer', async () => {
    const user = userEvent.setup();
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'POST') {
          posts += 1;
          return json({ url: 'http://localhost:8787/d/amaris-document' }, 201);
        }
        if (path.endsWith('/shares') && method === 'GET') return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const landing = screen.getByRole('region', { name: 'Landing pages' });
    const documents = screen.getByRole('region', { name: 'Documents send' });
    const film = within(landing).getByLabelText('Amaris Chosen video');
    await user.click(within(landing).getByRole('checkbox', { name: 'Amaris Anonymized' }));
    await user.type(film, 'https://cdn.example/amaris.mp4');
    expect(film).toHaveAttribute('aria-invalid', 'true');
    expect(within(landing).getByRole('alert')).toHaveTextContent(
      'An anonymized page cannot use a film that names the customer.',
    );
    expect(within(landing).getByRole('link', { name: 'Open Amaris' })).toHaveAttribute(
      'href',
      '/for/amaris?anon=1',
    );
    expect(within(documents).getByRole('link', { name: 'Amaris PowerPoint' })).toHaveAttribute(
      'href',
      '/api/landing-pages/amaris/pptx?anon=1',
    );
    await user.type(within(documents).getByLabelText('Amaris Recipients'), 'ada@example.com');
    await user.click(within(documents).getByRole('button', { name: 'Create the Amaris link' }));
    expect(posts).toBe(0);
    await user.click(within(landing).getByRole('checkbox', { name: 'Amaris Anonymized' }));
    expect(film).not.toHaveAttribute('aria-invalid', 'true');
    expect(within(landing).getByRole('link', { name: 'Open Amaris' })).toHaveAttribute(
      'href',
      '/for/amaris?film=https%3A%2F%2Fcdn.example%2Famaris.mp4',
    );
  });

  it('does not create a link when the expiry is outside the window', async () => {
    const user = userEvent.setup();
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'POST') {
          posts += 1;
          return json({ url: 'http://localhost:8787/d/amaris-document' }, 201);
        }
        if (path.endsWith('/shares') && method === 'GET') return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    const expiry = within(documents).getByLabelText('Amaris Expiry');
    fireEvent.change(expiry, { target: { value: '2020-01-01T00:00' } });
    expect(expiry).toHaveAttribute('aria-invalid', 'true');
    expect(within(documents).getByRole('alert')).toHaveTextContent(
      'Choose an expiry between 5 minutes and 366 days.',
    );
    await user.type(within(documents).getByLabelText('Amaris Recipients'), 'ada@example.com');
    await user.click(within(documents).getByRole('button', { name: 'Create the Amaris link' }));
    expect(posts).toBe(0);
    expect(within(documents).queryByLabelText('Amaris Document link')).not.toBeInTheDocument();
    const later = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const pad = (value: number) => String(value).padStart(2, '0');
    fireEvent.change(expiry, {
      target: {
        value: `${later.getFullYear()}-${pad(later.getMonth() + 1)}-${pad(later.getDate())}T${pad(later.getHours())}:${pad(later.getMinutes())}`,
      },
    });
    expect(expiry).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('does not offer the link after the share has expired', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path.endsWith('/shares') && method === 'GET') {
          return json({
            shares: path.includes('/amaris/')
              ? [
                  {
                    id: 'share-old',
                    expiresAt: Date.now() - 60_000,
                    revokedAt: null,
                    downloadAllowed: false,
                    watermarkEnabled: false,
                    anonymized: false,
                    recipients: ['ada@example.com'],
                    opens: 0,
                    film: null,
                    password: false,
                  },
                ]
              : [],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    const row = await within(documents).findByRole('listitem');
    expect(row).toHaveTextContent('Expired');
    expect(
      within(row).queryByRole('button', { name: 'Show the Amaris link for ada@example.com' }),
    ).not.toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: 'Revoke the Amaris link for ada@example.com' }),
    ).toBeVisible();
  });

  it('shows when someone outside the recipient list opened the document', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input).split('?')[0] ?? '';
        if (path.endsWith('/shares')) {
          return json({
            shares: path.includes('/mantu/')
              ? [
                  {
                    id: 'share-bea',
                    expiresAt: Date.UTC(2026, 11, 5),
                    revokedAt: null,
                    downloadAllowed: false,
                    watermarkEnabled: false,
                    anonymized: false,
                    recipients: ['ada@example.com'],
                    opens: 1,
                    forwarded: 1,
                    film: null,
                    password: false,
                  },
                ]
              : [],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    expect(await within(documents).findByText(/Forwarded/)).toBeVisible();
  });

  it('names the address that opened the document', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input).split('?')[0] ?? '';
        if (path.endsWith('/shares')) {
          return json({
            shares: path.includes('/amaris/')
              ? [
                  {
                    id: 'share-bea',
                    expiresAt: Date.UTC(2026, 11, 5),
                    revokedAt: null,
                    downloadAllowed: false,
                    watermarkEnabled: false,
                    anonymized: false,
                    recipients: ['ada@example.com'],
                    opens: 1,
                    forwarded: 0,
                    film: null,
                    password: false,
                    opened: [{ email: 'bea@example.com', at: Date.UTC(2026, 10, 28, 12) }],
                  },
                ]
              : [],
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderStudio();
    const documents = screen.getByRole('region', { name: 'Documents send' });
    expect(await within(documents).findByText('bea@example.com')).toBeVisible();
  });
});
