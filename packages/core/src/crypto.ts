/**
 * Small Web Crypto helpers shared by OTP, session and link tokens. Web Crypto exists on Workers,
 * Node 22 and browsers, so core stays runtime-agnostic.
 */

const encoder = new TextEncoder();
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** A 256-bit random token in base64url: exactly 43 characters. */
export const BASE64URL_256BIT = /^[A-Za-z0-9_-]{43}$/;

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Unpadded base64url (RFC 4648 section 5). */
export function base64url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64URL.charAt((n >> 18) & 63) + B64URL.charAt((n >> 12) & 63);
    if (i + 1 < bytes.length) out += B64URL.charAt((n >> 6) & 63);
    if (i + 2 < bytes.length) out += B64URL.charAt(n & 63);
  }
  return out;
}

/** Decodes unpadded base64url; null when `text` is not canonical base64url. */
export function fromBase64url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    let n = 0;
    for (let j = 0; j < 4; j++) n = (n << 6) | Math.max(B64URL.indexOf(text.charAt(i + j)), 0);
    if (o < out.length) out[o++] = (n >> 16) & 0xff;
    if (o < out.length) out[o++] = (n >> 8) & 0xff;
    if (o < out.length) out[o++] = n & 0xff;
  }
  return base64url(out) === text ? out : null;
}

/** Cryptographically random token, base64url. Default 32 bytes = 256 bits. */
export function randomToken(byteLength = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256Hex(message: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(message))));
}

/**
 * SHA-256 of raw bytes, lowercase hex.
 * A view into a larger buffer is copied so the hash cannot read past that view.
 * A Uint8Array that already owns its whole buffer is hashed as it is.
 */
export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const ownsWhole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  const exact =
    ownsWhole && bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer) : bytes.slice();
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', exact)));
}

async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  return toHex(await hmacSha256(secret, message));
}

/** HMAC-SHA256 as unpadded base64url (the signature part of compact tokens). */
export async function hmacSha256Base64url(secret: string, message: string): Promise<string> {
  return base64url(await hmacSha256(secret, message));
}

/**
 * Pure-JS constant-time comparison for digests of equal length (hex SHA-256 / HMAC output), so the
 * loop never short-circuits on content. (`crypto.subtle.timingSafeEqual` is Workers-only.)
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
