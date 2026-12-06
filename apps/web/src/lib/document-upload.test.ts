import { MAX_DOCUMENT_BYTES } from '@vision/core';
import { describe, expect, it, vi } from 'vitest';
import { documentFileProblem, uploadDocument } from './document-upload';

describe('uploadDocument', () => {
  it('sends two parts and completes without putting the whole file in one body', async () => {
    const calls: { url: string; method: string; size: number }[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body;
      const size = body instanceof Blob ? body.size : 0;
      calls.push({ url, method, size });
      if (method === 'POST' && url === '/api/documents') {
        return Response.json({
          documentId: 'doc1',
          partSize: 4,
          partCount: 2,
          directUpload: true,
          partUrls: { '1': 'https://r2.example/1', '2': 'https://r2.example/2' },
        });
      }
      if (method === 'PUT' && url.startsWith('https://r2.example/')) {
        return new Response(null, { status: 200, headers: { etag: `"part-${url.slice(-1)}"` } });
      }
      if (method === 'POST' && url.endsWith('/complete')) {
        const sent = JSON.parse(String(init?.body)) as { parts: { partNumber: number }[] };
        expect(sent.parts.map((part) => part.partNumber)).toEqual([1, 2]);
        return Response.json({
          id: 'doc1',
          share: { id: 'share1', url: 'https://vision.example/files/tok', accessMode: 'public' },
        });
      }
      return Response.json({ error: { code: 'not_found', message: url } }, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const file = new File([new Uint8Array([1, 2, 3, 4, 5])], 'notes.pdf', {
      type: 'application/pdf',
    });
    const result = await uploadDocument({
      file,
      access: 'public',
      expiry: { kind: 'days', days: 7 },
      fetch: fetchMock,
    });
    expect(result.share?.url).toContain('/files/');
    const puts = calls.filter((call) => call.method === 'PUT');
    expect(puts.map((call) => call.size).sort((a, b) => b - a)).toEqual([4, 1]);
    expect(puts.every((call) => call.url.startsWith('https://r2.example/'))).toBe(true);
    expect(calls.some((call) => call.method === 'POST' && call.size > 5)).toBe(false);
    vi.unstubAllGlobals();
  });

  it('uploads a disk image and an executable the office list used to refuse', async () => {
    const posted: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'POST' && url === '/api/documents') {
        posted.push(JSON.parse(String(init?.body)));
        return Response.json({
          documentId: 'doc1',
          partSize: 8,
          partCount: 1,
          directUpload: false,
        });
      }
      if (method === 'PUT' && url.includes('/parts/')) {
        return Response.json({ etag: '"part-1"' });
      }
      if (method === 'POST' && url.endsWith('/complete')) {
        return Response.json({
          id: 'doc1',
          share: { id: 'share1', url: 'https://vision.example/files/tok', accessMode: 'email' },
        });
      }
      return Response.json({ error: { code: 'not_found', message: url } }, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    for (const file of [
      new File([Uint8Array.of(1, 2, 3)], 'Vision.dmg', { type: 'application/octet-stream' }),
      new File([Uint8Array.of(0x4d, 0x5a)], 'setup.exe', { type: '' }),
    ]) {
      const result = await uploadDocument({
        file,
        access: 'email',
        expiry: { kind: 'days', days: 7 },
        fetch: fetchMock,
      });
      expect(result.share?.accessMode).toBe('email');
    }
    expect(posted).toEqual([
      expect.objectContaining({
        filename: 'Vision.dmg',
        contentType: 'application/octet-stream',
        access: 'email',
      }),
      expect.objectContaining({
        filename: 'setup.exe',
        contentType: 'application/octet-stream',
        access: 'email',
      }),
    ]);
    vi.unstubAllGlobals();
  });
});

describe('documentFileProblem', () => {
  it('allows a disk image and an executable, and still refuses an empty or oversized file', () => {
    expect(
      documentFileProblem({ name: 'Vision.dmg', size: 4, type: 'application/octet-stream' }),
    ).toBeNull();
    expect(documentFileProblem({ name: 'setup.exe', size: 2, type: '' })).toBeNull();
    expect(documentFileProblem({ name: 'page.html', size: 12, type: 'text/html' })).toBeNull();
    expect(
      documentFileProblem({ name: 'setup.exe', size: 0, type: 'application/octet-stream' }),
    ).toBe('setup.exe is empty.');
    expect(
      documentFileProblem({
        name: 'setup.exe',
        size: MAX_DOCUMENT_BYTES + 1,
        type: 'application/octet-stream',
      }),
    ).toMatch(/larger than 3 GB/);
  });
});
