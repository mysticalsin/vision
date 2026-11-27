import { base64url, constantTimeEqual, fromBase64url } from '../crypto.js';

const ITERATIONS = 100_000;
export const PASSWORD_ATTEMPT_LIMIT = 5;
export const PASSWORD_WINDOW_MS = 15 * 60 * 1000;

export function passwordAcceptable(password: string): boolean {
  return password.length >= 8 && password.length <= 200;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    key,
    256,
  );
  return `pbkdf2$${ITERATIONS}$${base64url(salt)}$${base64url(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  const saltPart = parts[2];
  const hashPart = parts[3];
  if (!saltPart || !hashPart || !Number.isFinite(iterations) || iterations < 1) return false;
  const decoded = fromBase64url(saltPart);
  if (!decoded) return false;
  const salt = new Uint8Array(decoded.byteLength);
  salt.set(decoded);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    256,
  );
  return constantTimeEqual(base64url(new Uint8Array(bits)), hashPart);
}
