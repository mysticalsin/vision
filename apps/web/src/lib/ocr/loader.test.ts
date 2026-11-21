/**
 * Model bytes are fetched from this origin, checked, and refused on a mismatch.
 * Nothing is fetched and nothing is written to browser storage before Allow.
 */
import { sha256HexBytes } from '@vision/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadOcrModels, OcrModelRefused, verifiedModelFetch } from './loader';
import type { OcrModelFile } from './manifest';

const ORIGIN = 'https://vision.test';

async function pinned(bytes: Uint8Array, sha256 = ''): Promise<OcrModelFile> {
  return {
    repo: 'onnx-community/GLM-OCR-ONNX',
    revision: 'aea46198f09e3aa2b63422dd234f1cc66afffe52',
    path: 'config.json',
    bytes: bytes.byteLength,
    sha256: sha256 || (await sha256HexBytes(bytes)),
  };
}

function storageSpies() {
  const put = vi.fn(async () => undefined);
  const match = vi.fn(async () => undefined);
  const open = vi.fn(async () => ({ put, match }));
  const idbOpen = vi.fn();
  vi.stubGlobal('caches', { open });
  vi.stubGlobal('indexedDB', { open: idbOpen });
  return { put, match, open, idbOpen };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loadOcrModels', () => {
  it('refuses a file whose sha256 does not match and does not store it', async () => {
    const bytes = new TextEncoder().encode('not-the-model');
    const files = [await pinned(bytes, '0'.repeat(64))];
    const fetchImpl = vi.fn(async () => new Response(bytes));
    const storage = storageSpies();
    await expect(
      loadOcrModels({
        allowed: true,
        origin: ORIGIN,
        files,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ name: 'OcrModelRefused', reason: 'checksum' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const url = String((fetchImpl.mock.calls as unknown[][])[0]?.[0]);
    expect(url.startsWith(`${ORIGIN}/models/`)).toBe(true);
    expect(url).not.toContain('huggingface.co');
    expect(storage.open).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.idbOpen).not.toHaveBeenCalled();
  });

  it('does not fetch or touch browser storage before Allow', async () => {
    const files = [await pinned(new TextEncoder().encode('model'))];
    const fetchImpl = vi.fn();
    const storage = storageSpies();
    await expect(
      loadOcrModels({
        allowed: false,
        origin: ORIGIN,
        files,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(OcrModelRefused);
    await expect(
      loadOcrModels({
        allowed: false,
        origin: ORIGIN,
        files,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ reason: 'not-allowed' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(storage.open).not.toHaveBeenCalled();
    expect(storage.match).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.idbOpen).not.toHaveBeenCalled();
  });

  it('returns the bytes once the digest matches', async () => {
    const bytes = new TextEncoder().encode('model-bytes');
    const files = [await pinned(bytes)];
    const fetchImpl = vi.fn(async () => new Response(bytes));
    const loaded = await loadOcrModels({
      allowed: true,
      origin: ORIGIN,
      files,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const got = loaded.get(
      '/models/onnx-community/GLM-OCR-ONNX/aea46198f09e3aa2b63422dd234f1cc66afffe52/config.json',
    );
    expect([...(got ?? [])]).toEqual([...bytes]);
  });
});

describe('verifiedModelFetch', () => {
  it('refuses a host that is not this origin', async () => {
    const fetchImpl = verifiedModelFetch(new Map(), ORIGIN);
    await expect(
      fetchImpl('https://huggingface.co/onnx-community/GLM-OCR-ONNX/resolve/x/config.json'),
    ).rejects.toMatchObject({
      name: 'OcrModelRefused',
      reason: 'unreachable',
    });
  });

  it('serves a verified file from memory and does not call the network', async () => {
    const bytes = new TextEncoder().encode('cached');
    const path = '/models/onnx-community/GLM-OCR-ONNX/rev/config.json';
    const fetchImpl = verifiedModelFetch(new Map([[path, bytes]]), ORIGIN);
    const response = await fetchImpl(`${ORIGIN}${path}`);
    expect(response.status).toBe(200);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...bytes]);
  });
});
