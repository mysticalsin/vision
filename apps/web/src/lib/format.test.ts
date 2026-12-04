import { describe, expect, it } from 'vitest';
import { mailtoAddress } from './format';

describe('mailtoAddress', () => {
  it('preserves the @ delimiter for standard addresses per RFC 6068', () => {
    expect(mailtoAddress('privacy@mantu.com')).toBe('privacy@mantu.com');
    expect(mailtoAddress('user.name@sub.example.org')).toBe('user.name@sub.example.org');
  });

  it('percent-encodes query, header, fragment, comma, and control characters to block injection', () => {
    const injected = mailtoAddress('ada@example.com?bcc=evil@example.test&body=phish');
    expect(injected).toBe(
      `ada@${encodeURIComponent('example.com?bcc=evil@example.test&body=phish')}`,
    );
    expect(injected).not.toMatch(/[?&#,\r\n]/);

    const multiRecipient = mailtoAddress('ada@example.com,evil@example.test');
    expect(multiRecipient).toBe(`ada@${encodeURIComponent('example.com,evil@example.test')}`);
    expect(multiRecipient).not.toContain(',');

    const preAtQuery = mailtoAddress('ada?bcc=evil@example.test');
    expect(preAtQuery).toBe(`${encodeURIComponent('ada?bcc=evil')}@example.test`);
    expect(preAtQuery).not.toContain('?');
  });

  it('falls back to full URI-component encoding when no @ is present', () => {
    expect(mailtoAddress('not-an-email?bcc=x')).toBe(encodeURIComponent('not-an-email?bcc=x'));
  });
});
