import { GLM_WEIGHT_FILES, weightUrl } from '@vision/core';
import { describe, expect, it } from 'vitest';
import { downloadWeights, type WeightCache, type WeightFetch } from './weights.js';

function cacheOf(): WeightCache & { puts: string[] } {
  const stored = new Map<string, Uint8Array>();
  return {
    puts: [],
    async match(url) {
      const bytes = stored.get(url);
      return bytes ? new Response(bytes.slice()) : undefined;
    },
    async put(url, bytes) {
      this.puts.push(url);
      stored.set(url, bytes.slice());
    },
    async delete(url) {
      stored.delete(url);
    },
  };
}

describe('weight download', () => {
  it('does not fetch or store anything the manifest does not name, and sends no body', async () => {
    const document = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const documentHex = [...document].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const calls: { url: string; method: string; body: string }[] = [];
    const fetchImpl: WeightFetch = async (url, init) => {
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body == null ? '' : String(init.body),
      });
      return new Response(new Uint8Array(8));
    };
    const cache = cacheOf();
    await expect(downloadWeights(fetchImpl, cache)).rejects.toThrow('weight mismatch');
    expect(cache.puts).toEqual([]);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.method).toBe('GET');
      expect(call.body).toBe('');
      expect(call.url.startsWith('https://huggingface.co/')).toBe(true);
      expect(`${call.url}${call.body}`.includes(documentHex)).toBe(false);
    }
    const first = GLM_WEIGHT_FILES[0];
    expect(calls[0]?.url).toBe(first ? weightUrl(first) : '');
  });
});
