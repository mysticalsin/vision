import { describe, expect, it } from 'vitest';
import { blockedIpv4, checkAllowlistOrigin, checkServerUrl } from './allowlist.js';

const okOrigin = (input: string, origin: string) => {
  const result = checkAllowlistOrigin(input);
  expect(result.ok, input).toBe(true);
  if (result.ok) expect(result.origin).toBe(origin);
};

const badOrigin = (input: string) => {
  expect(checkAllowlistOrigin(input).ok, input).toBe(false);
};

describe('allowlist origin', () => {
  it('accepts an https origin and lowercases the host, dropping the default port', () => {
    okOrigin('https://wiki.example.com', 'https://wiki.example.com');
    okOrigin('https://Wiki.Example.com:443', 'https://wiki.example.com');
    okOrigin('https://wiki.example.com:8443', 'https://wiki.example.com:8443');
    okOrigin('https://wiki.example.com/', 'https://wiki.example.com');
  });

  it('rejects http, a path, userinfo, IP literals, and private, loopback, and link-local addresses', () => {
    for (const input of [
      'http://wiki.example.com',
      'https://wiki.example.com/mcp',
      'https://user:pass@wiki.example.com',
      'https://wiki.example.com/mcp?q=1',
      'https://127.0.0.1',
      'https://127.0.0.1:8443',
      'https://10.1.2.3',
      'https://192.168.0.5',
      'https://172.16.0.1',
      'https://172.31.255.255',
      'https://169.254.169.254',
      'https://0.0.0.0',
      'https://8.8.8.8',
      'https://[::1]',
      'https://[::]',
      'https://[fe80::1]',
      'https://[fc00::1]',
      'https://[::ffff:127.0.0.1]',
      'https://localhost',
      'https://localhost.localdomain',
      'https://metadata.google.internal',
      'not a url',
      'https://wiki.example.com#frag',
      'https:/allowed.com:8443/mcp',
      'https://127.0.0.1.nip.io',
      'https://169.254.169.254.nip.io',
      'https://app.sslip.io',
      'https://localtest.me',
      'https://admin.localtest.me',
      'https://lvh.me',
      'https://app.lvh.me',
      'https://foo.localhost',
      'https://metadata.goog',
      'https://metadata.google.internal',
    ]) {
      badOrigin(input);
    }
  });

  it('rejects a single-slash URL that the parser would repair onto another port', () => {
    expect(checkServerUrl('https:/allowed.com:8443/mcp', ['https://allowed.com']).ok).toBe(false);
    expect(checkAllowlistOrigin('https:/allowed.com:8443/mcp').ok).toBe(false);
  });
});

describe('IPv4 private-range table', () => {
  it('pins each range the table names, including the loopback arm', () => {
    for (const host of [
      '0.0.0.0',
      '10.0.0.1',
      '10.255.255.255',
      '127.0.0.1',
      '127.255.255.255',
      '100.64.0.0',
      '100.127.255.255',
      '169.254.0.1',
      '169.254.169.254',
      '172.16.0.0',
      '172.31.255.255',
      '192.168.0.1',
      '224.0.0.1',
      '255.255.255.255',
    ]) {
      expect(blockedIpv4(host), host).toBe(true);
    }
    for (const host of [
      '1.1.1.1',
      '8.8.8.8',
      '100.63.255.255',
      '100.128.0.0',
      '172.15.255.255',
      '172.32.0.0',
      '192.167.1.1',
      '192.169.1.1',
      '169.253.1.1',
      'not-an-ip',
    ]) {
      expect(blockedIpv4(host), host).toBe(false);
    }
  });
});

describe('server URL against the allowlist', () => {
  const list = ['https://wiki.example.com'];

  it('accepts an https URL whose origin is on the list', () => {
    const result = checkServerUrl('https://wiki.example.com/mcp', list);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.origin).toBe('https://wiki.example.com');
      expect(result.url).toBe('https://wiki.example.com/mcp');
    }
  });

  it('rejects empty labels, including a host with more than one trailing dot', () => {
    for (const input of [
      'https://localhost../mcp',
      'https://foo.nip.io../mcp',
      'https://foo..nip.io/mcp',
      'https://.localhost/mcp',
      'https://wiki..example.com/mcp',
    ]) {
      expect(checkServerUrl(input, [new URL(input).origin]).ok, input).toBe(false);
      expect(checkAllowlistOrigin(new URL(input).origin).ok, input).toBe(false);
    }
  });

  it('rejects an empty list, a different origin, userinfo, and a private host', () => {
    expect(checkServerUrl('https://wiki.example.com/mcp', []).ok).toBe(false);
    expect(checkServerUrl('https://other.example.com/mcp', list).ok).toBe(false);
    expect(checkServerUrl('https://user:secret@wiki.example.com/mcp', list).ok).toBe(false);
    expect(checkServerUrl('http://wiki.example.com/mcp', list).ok).toBe(false);
    expect(checkServerUrl('https://127.0.0.1/mcp', ['https://127.0.0.1']).ok).toBe(false);
    expect(checkServerUrl('https://10.0.0.8/mcp', ['https://10.0.0.8']).ok).toBe(false);
  });

  it('rejects userinfo, a query, or a fragment even when the parser would drop them', () => {
    for (const input of [
      'https://@wiki.example.com/mcp',
      'https://wiki.example.com/mcp?',
      'https://wiki.example.com/mcp#',
      'https://wiki.example.com/mcp?#',
      'https://wiki.example.com/mcp?q=1',
      'https://wiki.example.com/mcp#frag',
    ]) {
      const result = checkServerUrl(input, list);
      expect(result.ok, input).toBe(false);
      if (!result.ok) expect(result.message).not.toContain(input);
    }
  });
});
