import {
  GLM_CACHE_NAME,
  GLM_WEIGHT_FILES,
  weightHostAllowed,
  weightMatches,
  weightUrl,
  type WeightFile,
} from '@vision/core';

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface WeightFetch {
  (url: string, init?: { method?: string; body?: BodyInit | null }): Promise<Response>;
}

export interface WeightCache {
  match(url: string): Promise<Response | undefined>;
  put(url: string, bytes: Uint8Array): Promise<void>;
  delete(url: string): Promise<void>;
}

/** GET the pinned file. A bad host or a bad hash is not stored. The body is never a document. */
export async function downloadWeight(
  file: WeightFile,
  fetchImpl: WeightFetch,
  cache: WeightCache,
): Promise<void> {
  const url = weightUrl(file);
  if (!weightHostAllowed(url)) throw new Error('weight host');
  const cached = await cache.match(url);
  if (cached) {
    const bytes = new Uint8Array(await cached.arrayBuffer());
    const hash = await sha256Hex(bytes);
    if (weightMatches(file, bytes, hash)) return;
    await cache.delete(url);
  }
  const response = await fetchImpl(url, { method: 'GET' });
  const finalUrl = response.url || url;
  if (!weightHostAllowed(finalUrl)) throw new Error('weight host');
  const bytes = new Uint8Array(await response.arrayBuffer());
  const hash = await sha256Hex(bytes);
  if (!weightMatches(file, bytes, hash)) {
    await cache.delete(url);
    throw new Error('weight mismatch');
  }
  await cache.put(url, bytes);
}

export async function downloadWeights(fetchImpl: WeightFetch, cache: WeightCache): Promise<void> {
  for (const file of GLM_WEIGHT_FILES) await downloadWeight(file, fetchImpl, cache);
}

export async function browserWeightCache(): Promise<WeightCache> {
  const cache = await caches.open(GLM_CACHE_NAME);
  return {
    match: async (url) => (await cache.match(url)) ?? undefined,
    put: async (url, bytes) => {
      await cache.put(url, new Response(bytes.slice()));
    },
    delete: async (url) => {
      await cache.delete(url);
    },
  };
}

export async function weightsStored(): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  const keys = await caches.keys();
  if (!keys.includes(GLM_CACHE_NAME)) return false;
  const cache = await caches.open(GLM_CACHE_NAME);
  const first = GLM_WEIGHT_FILES[0];
  if (!first) return false;
  return (await cache.match(weightUrl(first))) !== undefined;
}

export async function removeWeights(): Promise<void> {
  if (typeof caches === 'undefined') return;
  await caches.delete(GLM_CACHE_NAME);
}
