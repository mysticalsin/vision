import {
  capToolNames,
  checkServerUrl,
  MCP_RESPONSE_MAX_BYTES,
  MCP_TEST_TIMEOUT_MS,
  type McpErrorClass,
  type McpProbe,
  type McpProbeResult,
  type McpTransport,
} from '@vision/core';

const PROTOCOL = '2024-11-05';

interface RpcOk {
  ok: true;
  status: number;
  contentType: string;
  body: string;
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

async function rpc(
  fetchImpl: typeof fetch,
  url: string,
  token: string,
  signal: AbortSignal,
  allowlist: readonly string[],
  message: Record<string, unknown>,
): Promise<RpcOk | RpcFail> {
  const response = await fetchImpl(url, {
    method: 'POST',
    redirect: 'manual',
    signal,
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'MCP-Protocol-Version': PROTOCOL,
    },
    body: JSON.stringify(message),
  });
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location');
    let next: URL | null;
    try {
      next = location ? new URL(location, url) : null;
    } catch {
      next = null;
    }
    const allowed =
      next !== null && next.origin === new URL(url).origin && allowlist.includes(next.origin);
    if (!allowed) return { ok: false, errorClass: 'off_allowlist' };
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
  };
}

/** Workers fetch adapter. Called only when an administrator runs Test, and only for an allowlisted https URL. */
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
}

/**
 * Development and e2e transport. It does not dial a network and it does not invent an example server.
 * Tests pass their own transport.
 */
export class FakeMcpTransport implements McpTransport {
  async probe(input: McpProbe): Promise<McpProbeResult> {
    const gate = checkServerUrl(input.serverUrl, input.allowlist);
    if (!gate.ok) return { outcome: 'failed', errorClass: 'off_allowlist', elapsedMs: 0 };
    return { outcome: 'success', tools: ['search', 'read'], elapsedMs: 1 };
  }
}
