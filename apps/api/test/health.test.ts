import { describe, expect, it } from 'vitest';
import { testApp } from './helpers.js';

describe('GET /api/health', () => {
  it('answers ok when D1 answers SELECT 1, without sign-in', async () => {
    const app = testApp();
    const res = await app.request('https://vision.test/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, db: 'ok' });
  });
});