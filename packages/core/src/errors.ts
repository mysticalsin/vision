export type ErrorCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation'
  | 'rate_limited'
  | 'gone'
  | 'length_required'
  | 'payload_too_large'
  | 'unavailable';

export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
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

/** Domain error; adapters map `status` to the transport (HTTP) response. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message?: string, details?: unknown) {
    super(message ?? code);
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details;
  }
}

/**
 * Thrown by a Mailer when email delivery is switched off (MAILER=disabled).
 * Callers that must not reveal state (OTP request endpoints) catch it and still answer with
 * the generic 202; anything else treats it as a plain server-side failure.
 */
export class MailerDisabledError extends Error {
  constructor(message = 'Email delivery is not configured') {
    super(message);
    this.name = 'MailerDisabledError';
  }
}
