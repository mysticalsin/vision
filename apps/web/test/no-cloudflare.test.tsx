import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PrivacyNoticeFull } from '@/components/viewer/PrivacyNotice';
import { createRoutes } from '@/router';
import { json, renderRoutes } from './helpers';

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function filesIn(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(path));
    else if (/\.(tsx|ts)$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** Comments and the auth provider id may name the host. Rendered copy may not. */
function visibleSource(source: string): string {
  return stripComments(source).replaceAll('cloudflare-access', '');
}

function stubAccess() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split('?')[0];
      if (path === '/api/me') return json({ error: { code: 'unauthenticated' } }, 401);
      if (path === '/api/public/meta') {
        return json({
          privacyContactEmail: 'privacy@mantu.com',
          authProvider: 'cloudflare-access',
        });
      }
      if (path === '/api/public/s/tok') {
        return json({
          state: 'active',
          sender: { name: 'Ada' },
          title: 'Demo',
          message: null,
          itemCount: 1,
          expiresAt: null,
        });
      }
      if (path === '/api/public/s/tok/reel') {
        return json({ error: { code: 'unauthenticated' } }, 401);
      }
      return json({ error: { code: 'not_found' } }, 404);
    }),
  );
}

describe('no Cloudflare in user-facing copy', () => {
  it('does not render the name on the staff sign-in page, the screening sign-in, or the privacy notice', async () => {
    stubAccess();
    const staff = renderRoutes(createRoutes, ['/sign-in']);
    expect(
      await screen.findByRole('button', { name: 'Sign in with email code' }),
    ).toBeInTheDocument();
    expect(staff.container.textContent ?? '').not.toMatch(/cloudflare/i);
    staff.unmount();

    stubAccess();
    const viewer = renderRoutes(createRoutes, ['/s/tok']);
    expect(await screen.findByRole('button', { name: 'Verify my email' })).toBeInTheDocument();
    expect(viewer.container.textContent ?? '').not.toMatch(/cloudflare/i);
    viewer.unmount();

    const notice = render(<PrivacyNoticeFull contact="privacy@mantu.com" />);
    expect(notice.container.textContent ?? '').not.toMatch(/cloudflare/i);
  });

  it('keeps the name out of user-facing source and the customer privacy notice', () => {
    for (const file of filesIn(join(process.cwd(), 'src'))) {
      expect(visibleSource(readFileSync(file, 'utf8')), file).not.toMatch(/cloudflare/i);
    }
    const notice = readFileSync(join(process.cwd(), '../../docs/gdpr/privacy-notice.md'), 'utf8');
    const customer = notice.split('## Maintainer notes')[0] ?? notice;
    expect(customer).not.toMatch(/cloudflare/i);
    const consent = readFileSync(join(process.cwd(), '../../docs/gdpr/consent-copy.md'), 'utf8');
    expect(consent).not.toMatch(/cloudflare/i);
  });
});
