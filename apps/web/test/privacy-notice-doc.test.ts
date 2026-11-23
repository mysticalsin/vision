import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const notice = readFileSync(join(process.cwd(), '../../docs/gdpr/privacy-notice.md'), 'utf8');
const customer = notice.split('## Maintainer notes')[0] ?? notice;

describe('privacy notice document', () => {
  it('matches the page on cookies, the last visit, and the denial time', () => {
    expect(customer).not.toMatch(/30 minutes/);
    expect(customer).not.toMatch(/Two cookies/);
    expect(customer).not.toMatch(/Three cookies/);
    expect(customer).toMatch(/Strictly necessary cookies only/);
    expect(customer).toMatch(/only when a separate sign-in provider sends the code/);
    expect(customer).toMatch(/__Host-vision_viewer/);
    expect(customer).toMatch(/__Host-vision_session/);
    expect(customer).toMatch(/as long as our sign-in provider is configured to keep it/);
    expect(customer).not.toMatch(/cloudflare/i);
    expect(customer).toMatch(
      /It updates on each sign-in and, if you allow tracking, while you watch/,
    );
    expect(customer).toMatch(/we replace your last visit time with the time you said no/);
    expect(customer).toMatch(/sent to our AI provider/);
    expect(customer).not.toMatch(/demo/i);
  });
});
