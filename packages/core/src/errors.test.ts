import { describe, expect, it } from 'vitest';
import { AppError, type ErrorCode } from './errors.js';

describe('AppError', () => {
  const statuses: Record<ErrorCode, number> = {
    unauthenticated: 401,
    forbidden: 403,
    not_found: 404,
    conflict: 409,
    validation: 400,
    rate_limited: 429,
    gone: 410,
    length_required: 411,
    payload_too_large: 413,
    unavailable: 503,
  };

  it.each(Object.entries(statuses))('maps %s to HTTP %i', (code, status) => {
    expect(new AppError(code as ErrorCode).status).toBe(status);
  });

  it('is an Error carrying code, message and details', () => {
    const err = new AppError('validation', 'bad body', { field: 'email' });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(AppError);
    expect(err.name).toBe('AppError');
    expect(err.code).toBe('validation');
    expect(err.message).toBe('bad body');
    expect(err.details).toEqual({ field: 'email' });
  });

  it('defaults the message to the code and leaves details undefined', () => {
    const err = new AppError('not_found');
    expect(err.message).toBe('not_found');
    expect(err.details).toBeUndefined();
  });
});
