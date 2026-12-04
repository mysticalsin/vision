import { env } from 'cloudflare:test';
import { createDb } from '@vision/db';
import { describe, expect, it, vi } from 'vitest';
import { testApp } from './helpers.js';

describe('GET /api/health', () => {
  it('answers ok when D1 answers SELECT 1, without sign-in', async () => {
    const app = testApp();
    const res = await app.request('https://vision.test/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, db: 'ok' });
  });

  it('returns a fixed 503 body when SELECT 1 fails, without leaking the error', async () => {
    const db = createDb(env.DB);
    const secret = 'binding DB leaked-stack at worker.ts:99';
    const spy = vi
      .spyOn(db, 'run')
      .mockRejectedValue(Object.assign(new Error(secret), { name: 'D1Error' }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const app = testApp({ db });
      const res = await app.request('https://vision.test/api/health');
      expect(res.status).toBe(503);
      const text = await res.text();
      expect(text).toBe('{"ok":false,"db":"error"}');
      expect(text).not.toContain('binding');
      expect(text).not.toContain('worker.ts');
      expect(text).not.toContain('stack');
      expect(text).not.toContain(secret);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const logged = log.mock.calls.find((call) => call[0] === 'health.db_failed');
      expect(logged?.[1]).toBe(JSON.stringify({ error: 'D1Error' }));
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
  });
});
