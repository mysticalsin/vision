/** The failure shape every Vision endpoint returns: `{ error: { code, message, details? } }`. */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Sent as JSON. */
  body?: unknown;
  signal?: AbortSignal;
}

const GENERIC_MESSAGE = 'Something went wrong. Try again.';
const NETWORK_MESSAGE = 'Could not reach Vision. Check your connection and try again.';

/**
 * How long a JSON call may sit before it is the network error. Fifteen seconds is inside the
 * 15–20s bound: long enough for a slow answer, short enough that sign-in (which does not retry)
 * and analytics leave "Loading" and the skeleton tiles for the alert they already have.
 */
export const API_REQUEST_DEADLINE_MS = 15_000;

function networkError(timedOut = false): ApiError {
  return new ApiError(0, 'network', NETWORK_MESSAGE, timedOut ? { timedOut: true } : undefined);
}

/**
 * A refusal from the server (4xx). A dropped connection is status 0, and a 5xx is the server
 * failing: neither means the resource is gone.
 */
export function isClientError(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

/** True when a request already exhausted {@link API_REQUEST_DEADLINE_MS} and should surface its alert instead of auto-retrying. */
export function isTimedOutError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.code === 'network' &&
    typeof error.details === 'object' &&
    error.details !== null &&
    (error.details as { timedOut?: unknown }).timedOut === true
  );
}

/**
 * Aborts `signal` when the deadline passes, or sooner when `caller` aborts. The timer is cleared
 * by `clear`. The deadline does not abort `caller`: a caller abort stays the caller's own error,
 * and a query client that passed the signal must not treat the deadline as a cancellation.
 */
export function armRequestDeadline(caller: AbortSignal | undefined): {
  signal: AbortSignal;
  /** The deadline aborted the call, and the caller did not. */
  expired: () => boolean;
  clear: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_REQUEST_DEADLINE_MS);
  const onCallerAbort = () => controller.abort();
  if (caller) {
    if (caller.aborted) controller.abort();
    else caller.addEventListener('abort', onCallerAbort);
  }
  return {
    signal: controller.signal,
    expired: () => controller.signal.aborted && caller?.aborted !== true,
    clear: () => {
      clearTimeout(timer);
      caller?.removeEventListener('abort', onCallerAbort);
    },
  };
}

/** A database or stack message is not a sentence the UI may show. */
export function messageForUi(message: unknown): string {
  if (typeof message !== 'string' || message.trim() === '') return GENERIC_MESSAGE;
  if (/[\r\n]/.test(message) || /failed query:|sqlite|syntax error/i.test(message)) {
    return GENERIC_MESSAGE;
  }
  return message;
}

function errorFrom(status: number, payload: unknown): ApiError {
  const error = (payload as { error?: unknown } | undefined)?.error;
  if (error && typeof error === 'object') {
    const { code, message, details } = error as Record<string, unknown>;
    return new ApiError(
      status,
      typeof code === 'string' ? code : `http_${status}`,
      messageForUi(message),
      details,
    );
  }
  return new ApiError(status, `http_${status}`, GENERIC_MESSAGE);
}

/**
 * Calls the Vision API (same origin, session cookie). Every request carries `X-Vision-Request: 1`, which
 * the server requires on state-changing calls. Non-2xx responses, network failures, and a call that sits
 * past {@link API_REQUEST_DEADLINE_MS} throw `ApiError`. A signal the caller passed still rejects as
 * that abort, not as the network error.
 */
export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const { method = 'GET', body, signal } = options;
  const headers: Record<string, string> = { 'X-Vision-Request': '1', Accept: 'application/json' };
  const init: RequestInit = { method, headers, credentials: 'same-origin' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const deadline = armRequestDeadline(signal);
  init.signal = deadline.signal;

  try {
    const res = await fetch(path, init);
    const text = await res.text();
    let payload: unknown;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = undefined;
      }
    }
    if (!res.ok) throw errorFrom(res.status, payload);
    return payload as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    // A caller abort, or an abort fetch raised on its own, stays an AbortError. The deadline is the
    // network error the pages already show.
    if (err instanceof DOMException && err.name === 'AbortError' && !deadline.expired()) throw err;
    throw networkError(deadline.expired());
  } finally {
    deadline.clear();
  }
}
