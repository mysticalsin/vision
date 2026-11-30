import {
  capToolNames,
  checkServerUrl,
  MCP_RESPONSE_MAX_BYTES,
  MCP_TEST_TIMEOUT_MS,
  type McpCall,
  type McpCallResult,
  type McpErrorClass,
  type McpProbe,
  type McpProbeResult,
  type McpTransport,
} from '@vision/core';
import { pinnedFetch, type PinnedFetchReason } from '../net/pinned-fetch.js';

const PROTOCOL = '2024-11-05';

interface RpcOk {
  ok: true;
  status: number;
  contentType: string;
  body: string;
  headers: Headers;
}
interface RpcFail {
  ok: false;
  errorClass: McpErrorClass;
}

function elapsed(started: number): number {
  return Math.max(0, Date.now() - started);
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

async function readCapped(response: Response): Promise<string | 'too_big'> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MCP_RESPONSE_MAX_BYTES) {
      await reader.cancel();
      return 'too_big';
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function toolNames(body: string, contentType: string): string[] | null {
  const payload = contentType.includes('text/event-stream')
    ? body
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .filter((line) => line !== '' && line !== '[DONE]')
        .at(-1)
    : body;
  if (!payload) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  const tools = (parsed as { result?: { tools?: unknown } } | null)?.result?.tools;
  if (!Array.isArray(tools)) return null;
  const names: string[] = [];
  for (const tool of tools) {
    if (
      !tool ||
      typeof tool !== 'object' ||
      typeof (tool as { name?: unknown }).name !== 'string'
    ) {
      return null;
    }
    names.push((tool as { name: string }).name);
  }
  return names;
}

function errorClassFor(reason: PinnedFetchReason): McpErrorClass {
  if (reason === 'timeout') return 'timeout';
  if (reason === 'off_allowlist') return 'off_allowlist';
  if (reason === 'too_big' || reason === 'redirect') return 'bad_response';
  return 'unreachable';
}

function sessionOf(headers: Headers): string | null {
  const value = headers.get('mcp-session-id');
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > 200 || /[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

async function rpc(
  fetchImpl: typeof fetch,
  url: string,
  token: string,
  signal: AbortSignal,
  allowlist: readonly string[],
  message: Record<string, unknown>,
  session?: string | null,
): Promise<RpcOk | RpcFail> {
  const fetched = await pinnedFetch(
    url,
    {
      allowlist,
      token,
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': PROTOCOL,
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      body: JSON.stringify(message),
      signal,
      timeoutMs: MCP_TEST_TIMEOUT_MS,
      maxBytes: MCP_RESPONSE_MAX_BYTES,
    },
    fetchImpl,
  );
  if (!fetched.ok) return { ok: false, errorClass: errorClassFor(fetched.reason) };
  const response = fetched.response;
  // pinnedFetch follows the hops it accepts. A redirect that still arrives is not chased here.
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    return { ok: false, errorClass: 'bad_response' };
  }
  if (response.status === 401) {
    await response.body?.cancel();
    return { ok: false, errorClass: 'unauthenticated' };
  }
  if (response.status === 403) {
    await response.body?.cancel();
    return { ok: false, errorClass: 'permission' };
  }
  const body = await readCapped(response);
  if (body === 'too_big') return { ok: false, errorClass: 'bad_response' };
  if (response.status < 200 || response.status >= 300) {
    return { ok: false, errorClass: 'unreachable' };
  }
  return {
    ok: true,
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
    body,
    headers: response.headers,
  };
}

function rpcResult(body: string, contentType: string): unknown | undefined {
  const payload = contentType.includes('text/event-stream')
    ? body
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .filter((line) => line !== '' && line !== '[DONE]')
        .at(-1)
    : body;
  if (!payload) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || !('result' in parsed)) return undefined;
  if ('error' in parsed && (parsed as { error?: unknown }).error) return undefined;
  return (parsed as { result: unknown }).result;
}

function callFailure(errorClass: McpErrorClass): McpCallResult {
  return {
    outcome: errorClass === 'unauthenticated' ? 'unauthenticated' : 'failed',
    errorClass,
  };
}

/** Workers fetch adapter. Probe and tools/call both use this client, and only for an allowlisted https URL. */
export class FetchMcpTransport implements McpTransport {
  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  async probe(input: McpProbe): Promise<McpProbeResult> {
    const started = Date.now();
    const gate = checkServerUrl(input.serverUrl, input.allowlist);
    if (!gate.ok) return { outcome: 'failed', errorClass: 'off_allowlist', elapsedMs: 0 };
    const signal = AbortSignal.timeout(MCP_TEST_TIMEOUT_MS);
    try {
      const opened = await rpc(this.fetchImpl, gate.url, input.token, signal, input.allowlist, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: 'vision', version: '0.1.0' },
        },
      });
      if (!opened.ok)
        return {
          outcome: opened.errorClass === 'unauthenticated' ? 'unauthenticated' : 'failed',
          errorClass: opened.errorClass,
          elapsedMs: elapsed(started),
        };
      const noted = await rpc(this.fetchImpl, gate.url, input.token, signal, input.allowlist, {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
      if (!noted.ok)
        return {
          outcome: noted.errorClass === 'unauthenticated' ? 'unauthenticated' : 'failed',
          errorClass: noted.errorClass,
          elapsedMs: elapsed(started),
        };
      const listed = await rpc(this.fetchImpl, gate.url, input.token, signal, input.allowlist, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      });
      if (!listed.ok) {
        return {
          outcome: listed.errorClass === 'unauthenticated' ? 'unauthenticated' : 'failed',
          errorClass: listed.errorClass,
          elapsedMs: elapsed(started),
        };
      }
      const parsed = toolNames(listed.body, listed.contentType);
      if (!parsed)
        return { outcome: 'failed', errorClass: 'bad_response', elapsedMs: elapsed(started) };
      return {
        outcome: 'success',
        tools: capToolNames(parsed, input.token),
        elapsedMs: elapsed(started),
      };
    } catch (err) {
      const errorClass: McpErrorClass = isTimeout(err) ? 'timeout' : 'unreachable';
      return { outcome: 'failed', errorClass, elapsedMs: elapsed(started) };
    }
  }

  async call(input: McpCall): Promise<McpCallResult> {
    const gate = checkServerUrl(input.serverUrl, input.allowlist);
    if (!gate.ok) return { outcome: 'failed', errorClass: 'off_allowlist' };
    const name = input.name.trim();
    if (name === '' || (input.token !== '' && name.includes(input.token))) {
      return { outcome: 'failed', errorClass: 'bad_response' };
    }
    const signal = AbortSignal.timeout(MCP_TEST_TIMEOUT_MS);
    try {
      const opened = await rpc(this.fetchImpl, gate.url, input.token, signal, input.allowlist, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: 'vision', version: '0.1.0' },
        },
      });
      if (!opened.ok) return callFailure(opened.errorClass);
      const session = sessionOf(opened.headers);
      const noted = await rpc(
        this.fetchImpl,
        gate.url,
        input.token,
        signal,
        input.allowlist,
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        session,
      );
      if (!noted.ok) return callFailure(noted.errorClass);
      const called = await rpc(
        this.fetchImpl,
        gate.url,
        input.token,
        signal,
        input.allowlist,
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name, arguments: input.args },
        },
        session,
      );
      if (!called.ok) return callFailure(called.errorClass);
      const result = rpcResult(called.body, called.contentType);
      if (result === undefined) return { outcome: 'failed', errorClass: 'bad_response' };
      return { outcome: 'success', result };
    } catch (err) {
      return callFailure(isTimeout(err) ? 'timeout' : 'unreachable');
    }
  }
}

/**
 * Development and e2e transport. It does not dial a network.
 * A test advertises `spotlight_ref` and answers it with one reference.
 * The document address on that reference is not a film.
 */
/** A fixture answer for `spotlight_ref`. The document address is not a film. */
const SPOTLIGHT_FAKE_REFERENCE = {
  id: 'fake-spotlight-ref',
  title: 'Warehouse cutover',
  description: 'One region went live.',
  industry: null,
  valueEur: null,
  usageCount: 1,
  documentUrl: 'https://docs.example/warehouse.pdf',
  tags: [] as string[],
  scoreBps: 5000,
};

export class FakeMcpTransport implements McpTransport {
  async probe(input: McpProbe): Promise<McpProbeResult> {
    const gate = checkServerUrl(input.serverUrl, input.allowlist);
    if (!gate.ok) return { outcome: 'failed', errorClass: 'off_allowlist', elapsedMs: 0 };
    return { outcome: 'success', tools: ['search', 'read', 'spotlight_ref'], elapsedMs: 1 };
  }

  async call(input: McpCall): Promise<McpCallResult> {
    const gate = checkServerUrl(input.serverUrl, input.allowlist);
    if (!gate.ok) return { outcome: 'failed', errorClass: 'off_allowlist' };
    if (input.name !== 'spotlight_ref') return { outcome: 'failed', errorClass: 'unreachable' };
    return { outcome: 'success', result: { references: [SPOTLIGHT_FAKE_REFERENCE] } };
  }
}
