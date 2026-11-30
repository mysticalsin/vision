/** Cap for one test call, including every hop of that call. */
export const MCP_TEST_TIMEOUT_MS = 10_000;

/** The test reads at most this many bytes of a response. A larger body is a bad response. */
export const MCP_RESPONSE_MAX_BYTES = 256 * 1024;

/** How many tool names a test result may keep, and how long each name may be. */
export const MCP_TOOL_COUNT_MAX = 64;
export const MCP_TOOL_NAME_MAX = 128;

export type McpErrorClass =
  'unauthenticated' | 'permission' | 'timeout' | 'unreachable' | 'bad_response' | 'off_allowlist';

/** A stored name must not contain the token, or a piece of it this long. */
const TOKEN_PIECE = 8;

function carriesToken(value: string, token: string): boolean {
  if (token === '' || value === '') return false;
  if (value.includes(token)) return true;
  if (value.length >= TOKEN_PIECE && token.includes(value)) return true;
  if (token.length < TOKEN_PIECE) return false;
  for (let i = 0; i + TOKEN_PIECE <= token.length; i += 1) {
    if (value.includes(token.slice(i, i + TOKEN_PIECE))) return true;
  }
  return false;
}

/** Keeps at most the cap, shortens each name, and drops a name that carries the bearer token. */
export function capToolNames(names: readonly string[], token: string): string[] {
  const kept: string[] = [];
  for (const name of names) {
    if (kept.length >= MCP_TOOL_COUNT_MAX) break;
    const clipped = name.slice(0, MCP_TOOL_NAME_MAX);
    if (carriesToken(name, token) || carriesToken(clipped, token)) continue;
    kept.push(clipped);
  }
  return kept;
}

export interface McpProbe {
  serverUrl: string;
  token: string;
  allowlist: readonly string[];
}

export interface McpProbeSuccess {
  outcome: 'success';
  tools: string[];
  elapsedMs: number;
}

export interface McpProbeFailure {
  outcome: 'unauthenticated' | 'failed';
  errorClass: McpErrorClass;
  elapsedMs: number;
}

export type McpProbeResult = McpProbeSuccess | McpProbeFailure;

/** One `tools/call` on the same connection probe already uses. */
export interface McpCall {
  serverUrl: string;
  token: string;
  allowlist: readonly string[];
  name: string;
  args: Record<string, unknown>;
}

export interface McpCallSuccess {
  outcome: 'success';
  result: unknown;
}

export interface McpCallFailure {
  outcome: 'unauthenticated' | 'failed';
  errorClass: McpErrorClass;
}

export type McpCallResult = McpCallSuccess | McpCallFailure;

/**
 * Outbound MCP call. Core defines the port. The Cloudflare fetch adapter and the test fake live
 * outside this package, and this file does not call fetch.
 */
export interface McpTransport {
  probe(input: McpProbe): Promise<McpProbeResult>;
  /** `tools/call` through the same adapter as `probe`. */
  call(input: McpCall): Promise<McpCallResult>;
}
