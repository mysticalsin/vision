import { describe, expect, it } from 'vitest';

/**
 * The local security attack suite (`npm run security:attack`) boots `createApp` directly in Node
 * (outside workerd). Importing `@vision/cf` instead of a Workers-free subpath such as
 * `@vision/cf/seal` pulls in `cloudflare:workers` and crashes Node at module load time.
 */
describe('Node runtime compatibility for apps/api', () => {
  it('imports apps/api/src/app.ts in plain Node without cloudflare:* module errors', async () => {
    const mod = await import('../../../apps/api/src/app.ts');
    expect(typeof mod.createApp).toBe('function');
  }, 20_000);
});
