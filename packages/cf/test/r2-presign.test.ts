import { describe, expect, it } from 'vitest';
import { R2DirectUploadSigner } from '../src/storage/r2-presign.js';

describe('R2DirectUploadSigner', () => {
  const fixedClock = { now: () => Date.UTC(2026, 11, 4, 12, 0, 0) };

  it('signs a deterministic AWS SigV4 UploadPart URL on the EU R2 endpoint without leaking the secret', async () => {
    const secret = 'super-secret-r2-key-never-leaked-in-url';
    const signer = new R2DirectUploadSigner({
      accountId: 'acc123456',
      bucket: 'vision-media',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: secret,
      jurisdiction: 'eu',
      clock: fixedClock,
    });

    expect(signer.origin).toBe('https://acc123456.eu.r2.cloudflarestorage.com');

    const url = await signer.signUploadPart({
      key: 'videos/V1/versions/R1/source/Demo Cut (Final)!.mp4',
      uploadId: 'up/1+2=3',
      partNumber: 2,
      contentLength: 8_388_608,
      expiresInSeconds: 900,
    });

    expect(url).not.toContain(secret);
    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://acc123456.eu.r2.cloudflarestorage.com');
    expect(parsed.pathname).toBe(
      '/vision-media/videos/V1/versions/R1/source/Demo%20Cut%20%28Final%29%21.mp4',
    );
    expect(parsed.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(parsed.searchParams.get('X-Amz-Credential')).toBe(
      'AKIAEXAMPLE/20261204/auto/s3/aws4_request',
    );
    expect(parsed.searchParams.get('X-Amz-Date')).toBe('20261204T120000Z');
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(parsed.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(parsed.searchParams.get('partNumber')).toBe('2');
    expect(parsed.searchParams.get('uploadId')).toBe('up/1+2=3');
    expect(parsed.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);

    // Identical inputs produce identical signature.
    const repeat = await signer.signUploadPart({
      key: 'videos/V1/versions/R1/source/Demo Cut (Final)!.mp4',
      uploadId: 'up/1+2=3',
      partNumber: 2,
      contentLength: 8_388_608,
      expiresInSeconds: 900,
    });
    expect(repeat).toBe(url);

    // Changing partNumber changes signature.
    const otherPart = await signer.signUploadPart({
      key: 'videos/V1/versions/R1/source/Demo Cut (Final)!.mp4',
      uploadId: 'up/1+2=3',
      partNumber: 3,
      contentLength: 8_388_608,
      expiresInSeconds: 900,
    });
    expect(new URL(otherPart).searchParams.get('X-Amz-Signature')).not.toBe(
      parsed.searchParams.get('X-Amz-Signature'),
    );
  });

  it('supports default (non-EU) R2 jurisdiction and clamps expiry into [60, 3600]', async () => {
    const signer = new R2DirectUploadSigner({
      accountId: 'acc999',
      bucket: 'vision-media',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-key-0123456789',
      jurisdiction: 'default',
      clock: fixedClock,
    });
    expect(signer.origin).toBe('https://acc999.r2.cloudflarestorage.com');
    const short = new URL(
      await signer.signUploadPart({
        key: 'a/b.mp4',
        uploadId: 'u1',
        partNumber: 1,
        contentLength: 100,
        expiresInSeconds: 5,
      }),
    );
    expect(short.searchParams.get('X-Amz-Expires')).toBe('60');
    const long = new URL(
      await signer.signUploadPart({
        key: 'a/b.mp4',
        uploadId: 'u1',
        partNumber: 1,
        contentLength: 100,
        expiresInSeconds: 99_999,
      }),
    );
    expect(long.searchParams.get('X-Amz-Expires')).toBe('3600');
  });
});
