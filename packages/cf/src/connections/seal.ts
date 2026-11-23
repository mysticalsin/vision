import { base64url, fromBase64url } from '@vision/core';

const MIN_KEY = 32;
const VERSION = 'v1';
/** Distinct from the share-link sealer, which hashes the secret with SHA-256 and no label. */
const KDF_INFO = 'vision-mcp-credential-v1';
const enc = new TextEncoder();

function assertKey(secret: string): void {
  if (typeof secret !== 'string' || secret.length < MIN_KEY) {
    throw new Error('MCP_CREDENTIAL_KEY is not set');
  }
}

async function mcpKey(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode('vision-mcp-credential'),
      info: enc.encode(KDF_INFO),
    },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** AES-GCM of a connection token, bound to the row id. The ciphertext does not contain the token. */
export async function sealCredential(
  secret: string,
  connectionId: string,
  token: string,
): Promise<string> {
  assertKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(connectionId) },
      await mcpKey(secret),
      enc.encode(token),
    ),
  );
  return `${VERSION}.${base64url(iv)}.${base64url(cipher)}`;
}

/** Opens a sealed token for this row. A missing key, a bad version, or a bad ciphertext fails closed. */
export async function openCredential(
  secret: string,
  connectionId: string,
  sealed: string,
): Promise<string> {
  assertKey(secret);
  const [version, ivText, cipherText, extra] = sealed.split('.');
  const iv = ivText ? fromBase64url(ivText) : null;
  const cipher = cipherText ? fromBase64url(cipherText) : null;
  if (version !== VERSION || extra !== undefined || !iv || iv.length !== 12 || !cipher) {
    throw new Error('The stored credential could not be opened');
  }
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: new Uint8Array(iv),
        additionalData: enc.encode(connectionId),
      },
      await mcpKey(secret),
      new Uint8Array(cipher),
    );
    return new TextDecoder().decode(new Uint8Array(plain));
  } catch {
    throw new Error('The stored credential could not be opened');
  }
}
