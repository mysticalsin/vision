import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BROWSER_STORES, cookieSentence, noticeCookies } from '@vision/core';
import { describe, expect, it } from 'vitest';
import { PrivacyNoticeFull } from '@/components/viewer/PrivacyNotice';
import { renderWithProviders } from './helpers';

function customerNotice(): string {
  const notice = readFileSync(join(process.cwd(), '../../docs/gdpr/privacy-notice.md'), 'utf8');
  return notice.split('## Maintainer notes')[0] ?? notice;
}

function section(text: string, title: string, next: string): string {
  const start = text.indexOf(title);
  const end = text.indexOf(next, start + title.length);
  return text.slice(start, end === -1 ? undefined : end);
}

describe('one cookie list', () => {
  it('uses the same cookie sentences in both notice sections, the written notice, and the spec', () => {
    const written = customerNotice().replace(/\s+/g, ' ');
    const spec = readFileSync(
      join(process.cwd(), '../../specs/003-mcp-connections/spec.md'),
      'utf8',
    );
    const decisions = readFileSync(
      join(process.cwd(), '../../specs/003-mcp-connections/decisions.md'),
      'utf8',
    );
    for (const provider of ['otp', 'cloudflare-access'] as const) {
      const { container } = renderWithProviders(
        <PrivacyNoticeFull
          contact="privacy@example.test"
          retentionMonths={24}
          authProvider={provider}
        />,
      );
      const text = (container.textContent ?? '').replace(/\s+/g, ' ');
      const collected = section(text, 'What we collect', 'Why we collect it');
      const cookies = section(text, 'Cookies', 'Your rights');
      for (const cookie of noticeCookies(provider)) {
        const sentence = cookieSentence(cookie);
        expect(collected, sentence).toContain(sentence);
        expect(cookies, sentence).toContain(sentence);
        expect(written, sentence).toContain(sentence);
        expect(spec, cookie.name).toContain(cookie.name);
        expect(decisions, cookie.name).toContain(cookie.name);
      }
      expect(text).not.toMatch(/cloudflare/i);
    }
    const otp = renderWithProviders(
      <PrivacyNoticeFull contact="privacy@example.test" authProvider="otp" />,
    );
    expect(otp.container.textContent).not.toMatch(/Our sign-in provider's cookie/);
    expect(written).toMatch(/only when a separate sign-in provider sends the code/);
    expect(written).not.toMatch(/cloudflare/i);
  });

  it('lists the browser storage keys and what each one is for', () => {
    const { container } = renderWithProviders(<PrivacyNoticeFull contact="privacy@example.test" />);
    const text = container.textContent ?? '';
    const written = customerNotice();
    for (const store of BROWSER_STORES) {
      expect(text, store.key).toContain(store.key);
      expect(text, store.purpose).toContain(store.purpose);
      expect(written, store.key).toContain(store.key);
    }
    expect(text).not.toMatch(/cloudflare/i);
    expect(text).toContain(
      'Nothing is saved in this browser until you click Allow. No, thanks or a withdrawal removes it.',
    );
    expect(written).toContain(
      'Nothing is saved in this browser until you click Allow. No, thanks or a withdrawal removes it.',
    );
  });
});
