import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '@vision/core';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const NOW = 1_700_000_000_000;

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM upload_aborts').run();
  await env.DB.prepare('DELETE FROM sessions').run();
  await env.DB.prepare('DELETE FROM users').run();
});

describe('POST /api/admin/users/:id/clear-personal-data', () => {
  it('aborts that staff member’s pending uploads, then deletes those rows', async () => {
    const deps = testDeps({ clock: { now: () => NOW } });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');
    const key = `videos/${newId(NOW)}/versions/${newId(NOW)}/source/notes.mp4`;
    const uploadId = 'multipart-1';
    await env.DB.prepare(
      `INSERT INTO upload_aborts (id, key, r2_upload_id, owner_id, attempts, created_at)
       VALUES ('AB1', ?, ?, ?, 0, ?)`,
    )
      .bind(key, uploadId, member.user.id, NOW)
      .run();

    const order: string[] = [];
    vi.spyOn(deps.storage, 'abortMultipart').mockImplementation(async (abortedKey, abortedId) => {
      const still = await env.DB.prepare('SELECT id FROM upload_aborts WHERE id = ?')
        .bind('AB1')
        .first();
      order.push(still ? `abort-while-present:${abortedKey}:${abortedId}` : 'abort-after-delete');
    });

    const disabled = await call(app, 'PATCH', `/api/admin/users/${member.user.id}`, {
      cookie: admin.cookie,
      json: { disabled: true },
    });
    expect(disabled.status).toBe(200);
    expect(await env.DB.prepare('SELECT id FROM upload_aborts').all()).toMatchObject({
      results: [{ id: 'AB1' }],
    });

    const portal = await call(app, 'POST', '/api/admin/privacy/erase', {
      cookie: admin.cookie,
      json: { email: member.user.email, confirm: member.user.email },
    });
    expect(portal.status).toBe(409);
    expect(await env.DB.prepare('SELECT id FROM upload_aborts').all()).toMatchObject({
      results: [{ id: 'AB1' }],
    });

    const res = await call(app, 'POST', `/api/admin/users/${member.user.id}/clear-personal-data`, {
      cookie: admin.cookie,
    });
    expect(res.status).toBe(200);
    expect(order).toEqual([`abort-while-present:${key}:${uploadId}`]);
    expect((await env.DB.prepare('SELECT id FROM upload_aborts').all()).results).toEqual([]);
    const stored = await env.DB.prepare('SELECT email, name FROM users WHERE id = ?')
      .bind(member.user.id)
      .first<{ email: string; name: string | null }>();
    expect(stored?.email).toBe(`erased-${member.user.id}@erased.invalid`);
    expect(stored?.name).toBeNull();
  });
});
