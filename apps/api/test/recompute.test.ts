import { describe, expect, it } from 'vitest';
import { createDb, users } from '@vision/db';
import { env } from 'cloudflare:test';
import { recomputeAll } from '../src/access-scope.js';
import { testDeps } from './helpers.js';

describe('recomputeAll', () => {
  it('counts per-user failures without throwing', async () => {
    const db = createDb(env.DB);
    const disabled = await users.create(db, {
      email: 'disabled-recompute@example.test',
      role: 'member',
      createdAt: Date.now(),
    });
    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(Date.now(), disabled.id)
      .run();
    const deps = testDeps({ db });
    const summary = await recomputeAll(deps);
    expect(summary.failed).toBeGreaterThanOrEqual(1);
    expect(summary.errors.AppError).toBeGreaterThanOrEqual(1);
    expect(summary.users).toBeGreaterThanOrEqual(summary.failed);
  });
});
