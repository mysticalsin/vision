import type { Clock, DirectUploadSigner } from '@vision/core';

const enc = new TextEncoder();

export interface R2PresignConfig {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Matches the bucket's data-residency jurisdiction (`eu` for Vision production). */
  jurisdiction?: 'eu' | 'default';
  clock?: Clock;
}

/** RFC 3986 percent-encoding required by AWS Signature Version 4. */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeKeyPath(key: string): string {
  return key.split('/').map(encodeRfc3986).join('/');
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    out += (arr[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(data)));
}

async function hmacSha256(key: ArrayBuffer | Uint8Array, message: string): Promise<Uint8Array> {
  const raw = key instanceof Uint8Array ? key : new Uint8Array(key);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    raw as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(message));
  return new Uint8Array(sig);
}

function formatAmzDate(epochMs: number): { amzDate: string; dateStamp: string } {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  const timeStamp = `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  return { amzDate: `${dateStamp}T${timeStamp}Z`, dateStamp };
}

/**
 * Zero-dependency Web Crypto AWS SigV4 presigner for Cloudflare R2 S3-compatible multipart uploads.
 * Signs only `host` in `X-Amz-SignedHeaders` so browsers can PUT blobs directly with XHR/fetch
 * without custom CORS preflight headers.
 */
export class R2DirectUploadSigner implements DirectUploadSigner {
  readonly origin: string;
  private readonly host: string;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly clock: Clock;

  constructor(config: R2PresignConfig) {
    const sub = config.jurisdiction === 'default' ? '' : 'eu.';
    this.host = `${config.accountId}.${sub}r2.cloudflarestorage.com`;
    this.origin = `https://${this.host}`;
    this.bucket = config.bucket;
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
    this.clock = config.clock ?? { now: () => Date.now() };
  }

  async signUploadPart(input: {
    key: string;
    uploadId: string;
    partNumber: number;
    contentLength: number;
    expiresInSeconds: number;
  }): Promise<string> {
    const expires = Math.max(60, Math.min(3600, Math.floor(input.expiresInSeconds)));
    const { amzDate, dateStamp } = formatAmzDate(this.clock.now());
    const region = 'auto';
    const service = 's3';
    const scope = `${dateStamp}/${region}/${service}/aws4_request`;
    const canonicalUri = `/${encodeRfc3986(this.bucket)}/${encodeKeyPath(input.key)}`;

    const params: [string, string][] = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${this.accessKeyId}/${scope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(expires)],
      ['X-Amz-SignedHeaders', 'host'],
      ['partNumber', String(input.partNumber)],
      ['uploadId', input.uploadId],
    ];
    params.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const canonicalQuery = params
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');

    const canonicalRequest = [
      'PUT',
      canonicalUri,
      canonicalQuery,
      `host:${this.host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      await sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = await hmacSha256(enc.encode(`AWS4${this.secretAccessKey}`), dateStamp);
    const kRegion = await hmacSha256(kDate, region);
    const kService = await hmacSha256(kRegion, service);
    const kSigning = await hmacSha256(kService, 'aws4_request');
    const signature = toHex(await hmacSha256(kSigning, stringToSign));

    return `${this.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }
}
