import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, isClientError, isTimedOutError } from '@/lib/api';
import { createQueryClient } from '@/lib/query';
import { json } from './helpers';

function stubFetch(response: Response | Error | DOMException) {
  const fetchMock = vi.fn(async () => {
    if (!(response instanceof Response)) throw response;
    return response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const lastCall = (fetchMock: ReturnType<typeof stubFetch>) => {
  const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return { path, init, headers: init.headers as Record<string, string> };
};

describe('isClientError', () => {
  it('treats a dropped connection as retryable, not as a missing resource', () => {
    expect(isClientError(new ApiError(404, 'not_found', 'missing'))).toBe(true);
    expect(isClientError(new ApiError(400, 'validation', 'bad'))).toBe(true);
    expect(isClientError(new ApiError(0, 'network', 'down'))).toBe(false);
    expect(isClientError(new ApiError(503, 'unavailable', 'down'))).toBe(false);
  });
});

describe('api()', () => {
  it('sends the CSRF header and the session cookie on every request, GET included', async () => {
    const fetchMock = stubFetch(json({ ok: true }));
    await api('/api/me');
    const { path, init, headers } = lastCall(fetchMock);
    expect(path).toBe('/api/me');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect(headers['X-Vision-Request']).toBe('1');
  });

  it('sends a JSON body with the right method and content type', async () => {
    const fetchMock = stubFetch(json({ ok: true }, 202));
    await api('/api/auth/otp/request', { method: 'POST', body: { email: 'a@mantu.com' } });
    const { init, headers } = lastCall(fetchMock);
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"email":"a@mantu.com"}');
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['X-Vision-Request']).toBe('1');
  });

  it('sends no content type when there is no body', async () => {
    const fetchMock = stubFetch(json({ ok: true }));
    await api('/api/auth/signout', { method: 'POST' });
    expect(lastCall(fetchMock).headers['Content-Type']).toBeUndefined();
  });

  it('returns the parsed JSON body', async () => {
    stubFetch(json({ user: { id: '1' } }));
    await expect(api('/api/me')).resolves.toEqual({ user: { id: '1' } });
  });

  it('returns undefined for an empty body', async () => {
    stubFetch(new Response(null, { status: 204 }));
    await expect(api('/api/x', { method: 'DELETE' })).resolves.toBeUndefined();
  });

  it('turns an AppError body into an ApiError with code, message, details and status', async () => {
    stubFetch(
      json(
        {
          error: {
            code: 'rate_limited',
            message: 'Too many requests',
            details: { retryAfterMs: 5000 },
          },
        },
        429,
      ),
    );
    const err = await api('/api/auth/otp/request', { method: 'POST', body: {} }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 429,
      code: 'rate_limited',
      message: 'Too many requests',
      details: { retryAfterMs: 5000 },
    });
  });

  it('falls back to a generic error when the body is not an AppError', async () => {
    stubFetch(new Response('<html>Bad gateway</html>', { status: 502 }));
    const err = await api('/api/x').catch((e: unknown) => e);
    expect(err).toMatchObject({
      status: 502,
      code: 'http_502',
      message: 'Something went wrong. Try again.',
    });
  });

  it('does not show a raw database error in the UI', async () => {
    stubFetch(
      json(
        { error: { code: 'internal', message: 'Failed query: select "email" from users' } },
        500,
      ),
    );
    const err = await api('/api/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 500,
      code: 'internal',
      message: 'Something went wrong. Try again.',
    });
  });

  it('keeps an error code without a message usable', async () => {
    stubFetch(json({ error: { code: 'internal' } }, 500));
    const err = await api('/api/x').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 500, code: 'internal' });
    expect((err as ApiError).message).not.toBe('');
  });

  it('reports a network failure as code "network"', async () => {
    stubFetch(new TypeError('Failed to fetch'));
    const err = await api('/api/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: 'network' });
  });

  it('lets an abort through untouched', async () => {
    stubFetch(new DOMException('aborted', 'AbortError'));
    await expect(api('/api/x')).rejects.toMatchObject({ name: 'AbortError' });
  });
});

/** JSON calls must fail at 15s, inside the 15–20s bound. Part transfers are not made here. */
const DEADLINE_MS = 15_000;

/** A fetch that settles only when `signal` aborts, the way a hung browser request does. */
function hang(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (!signal) return;
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort);
  });
}

describe('JSON request deadline', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects a request that never finishes with the network error after the deadline', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => hang(init?.signal)),
    );
    let error: unknown;
    const pending = api('/api/public/meta').then(
      () => {
        error = new Error('resolved');
      },
      (err: unknown) => {
        error = err;
      },
    );
    await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1);
    expect(error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 0,
      code: 'network',
      message: 'Could not reach Vision. Check your connection and try again.',
    });
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets a caller abort win over the deadline', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => hang(init?.signal)),
    );
    const controller = new AbortController();
    let error: unknown;
    const pending = api('/api/x', { signal: controller.signal }).then(
      () => {
        error = new Error('resolved');
      },
      (err: unknown) => {
        error = err;
      },
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(error).toBeUndefined();
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    await pending;
    expect(error).toMatchObject({ name: 'AbortError' });
    expect(error).not.toBeInstanceOf(ApiError);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(error).toMatchObject({ name: 'AbortError' });
  });

  it('clears the deadline timer when the request succeeds', async () => {
    vi.useFakeTimers();
    stubFetch(json({ ok: true }));
    const pending = api<{ ok: boolean }>('/api/me');
    expect(vi.getTimerCount()).toBe(1);
    await expect(pending).resolves.toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('marks deadline expirations as timed-out so QueryClient does not auto-retry them', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => hang(init?.signal)),
    );
    const pending = api('/api/admin/analytics?days=30').catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    const error = await pending;
    expect(isTimedOutError(error)).toBe(true);
    expect(isTimedOutError(new ApiError(0, 'network', 'dropped'))).toBe(false);

    const retry = createQueryClient().getDefaultOptions().queries?.retry;
    expect(typeof retry).toBe('function');
    if (typeof retry === 'function') {
      expect(retry(0, error as Error)).toBe(false);
      expect(retry(0, new ApiError(0, 'network', 'dropped'))).toBe(true);
      expect(retry(0, new ApiError(503, 'unavailable', 'down'))).toBe(true);
    }
  });
});
