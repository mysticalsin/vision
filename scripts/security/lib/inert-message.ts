const PAYLOAD = '<img src=x';

/** A response the attack harness already parsed. Header names are lower case. */
export interface ScreeningResponse {
  headers: Record<string, string | string[] | undefined>;
  json: unknown;
}

function header(res: ScreeningResponse, name: string): string {
  const value = res.headers[name];
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function messageOf(json: unknown): unknown {
  if (json === null || typeof json !== 'object') return undefined;
  return (json as { message?: unknown }).message;
}

/**
 * H1.b's proof on the JSON body that carries the screening message.
 * A missing or non-string message fails the proof. It does not throw, so the
 * attack run can still print its summary.
 */
export function screeningMessageIsInert(res: ScreeningResponse): boolean {
  const message = messageOf(res.json);
  return (
    /^application\/json/.test(header(res, 'content-type')) &&
    header(res, 'x-content-type-options') === 'nosniff' &&
    typeof message === 'string' &&
    message.includes(PAYLOAD)
  );
}

/** The unverified landing withholds the sender's message: the field is absent. */
export function screeningMessageWithheld(json: unknown): boolean {
  if (json === null || typeof json !== 'object') return false;
  return !Object.hasOwn(json, 'message');
}
