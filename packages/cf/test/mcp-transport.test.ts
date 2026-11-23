import { MCP_RESPONSE_MAX_BYTES } from '@vision/core';
import { describe, expect, it } from 'vitest';
import { FetchMcpTransport } from '../src/connections/transport.js';

const TOKEN = 'synthetic-token-never-shown-0123456789';
const ALLOWED = 'https://wiki.example.com/mcp';

function transport(fetchImpl: typeof fetch) {
  return new FetchMcpTransport(fetchImpl);
}

describe('FetchMcpTransport', () => {
  it('does not call fetch for a private or rejected address', async () => {
    let calls = 0;
    const mcp = transport(async () => {
      calls += 1;
      return new Response('{}', { status: 200 });
    });
    const result = await mcp.probe({
      serverUrl: 'https://127.0.0.1/mcp',
      token: TOKEN,
      allowlist: ['https://127.0.0.1'],
    });
    expect(calls).toBe(0);
    expect(result).toMatchObject({ outcome: 'failed', errorClass: 'off_allowlist', elapsedMs: 0 });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('does not follow a redirect to a host that is not allowlisted', async () => {
    const urls: string[] = [];
    const mcp = transport(async (input) => {
      urls.push(String(input));
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://evil.example/mcp' },
      });
    });
    const result = await mcp.probe({
      serverUrl: ALLOWED,
      token: TOKEN,
      allowlist: ['https://wiki.example.com'],
    });
    expect(urls).toEqual([ALLOWED]);
    expect(result).toMatchObject({ outcome: 'failed', errorClass: 'off_allowlist' });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(JSON.stringify(result)).not.toContain('evil.example');
  });

  it('maps a timeout and an oversized body without returning the token', async () => {
    const timed = transport(async () => {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    });
    const timeout = await timed.probe({
      serverUrl: ALLOWED,
      token: TOKEN,
      allowlist: ['https://wiki.example.com'],
    });
    expect(timeout).toMatchObject({ outcome: 'failed', errorClass: 'timeout' });
    expect(JSON.stringify(timeout)).not.toContain(TOKEN);

    const oversized = transport(
      async () => new Response('x'.repeat(MCP_RESPONSE_MAX_BYTES + 1), { status: 200 }),
    );
    const tooBig = await oversized.probe({
      serverUrl: ALLOWED,
      token: TOKEN,
      allowlist: ['https://wiki.example.com'],
    });
    expect(tooBig).toMatchObject({ outcome: 'failed', errorClass: 'bad_response' });
    expect(JSON.stringify(tooBig)).not.toContain(TOKEN);
  });

  it('sends redirect manual, treats 403 as permission, and fails a redirect on initialized', async () => {
    const redirects: string[] = [];
    const forbidden = transport(async (_input, init) => {
      redirects.push((init as RequestInit | undefined)?.redirect ?? '');
      return new Response(null, { status: 403 });
    });
    const denied = await forbidden.probe({
      serverUrl: ALLOWED,
      token: TOKEN,
      allowlist: ['https://wiki.example.com'],
    });
    expect(redirects).toEqual(['manual']);
    expect(denied).toMatchObject({ outcome: 'failed', errorClass: 'permission' });
    expect(JSON.stringify(denied)).not.toContain(TOKEN);

    let calls = 0;
    const redirected = transport(async () => {
      calls += 1;
      if (calls === 1) return new Response('{}', { status: 200 });
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://evil.example/mcp' },
      });
    });
    const noted = await redirected.probe({
      serverUrl: ALLOWED,
      token: TOKEN,
      allowlist: ['https://wiki.example.com'],
    });
    expect(calls).toBe(2);
    expect(noted).toMatchObject({ outcome: 'failed', errorClass: 'off_allowlist' });
  });

  it('caps tool names and drops any name that contains the bearer token', async () => {
    const long = 'n'.repeat(200);
    const names = [`search-${TOKEN}`, ...Array.from({ length: 80 }, (_, i) => `${long}-${i}`)];
    let calls = 0;
    const mcp = transport(async () => {
      calls += 1;
      if (calls < 3) return new Response('{}', { status: 200 });
      return new Response(JSON.stringify({ result: { tools: names.map((name) => ({ name })) } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const result = await mcp.probe({
      serverUrl: ALLOWED,
      token: TOKEN,
      allowlist: ['https://wiki.example.com'],
    });
    expect(result.outcome).toBe('success');
    if (result.outcome !== 'success') return;
    expect(result.tools.length).toBeLessThanOrEqual(64);
    expect(result.tools.every((name) => name.length <= 128)).toBe(true);
    expect(result.tools.some((name) => name.includes(TOKEN))).toBe(false);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});
