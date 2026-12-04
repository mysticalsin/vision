/**
 * A job title is saved with the roles the person already has.
 * The title does not grant Bid Pipeline.
 */
import { ROLE_IDS } from '@vision/core';
import { describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

describe('job title and roles', () => {
  it('saves the title with the roles and does not open Bid Pipeline', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const person = await signedIn(deps, 'member');

    const saved = await call(app, 'PUT', `/api/admin/access/users/${person.user.id}/roles`, {
      cookie: admin.cookie,
      json: {
        roleIds: [ROLE_IDS.manager],
        reason: 'Set the desk',
        jobTitle: 'Producer',
      },
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { jobTitle: string | null; roleIds: string[] };
    expect(body.jobTitle).toBe('Producer');
    expect(body.roleIds).toEqual([ROLE_IDS.manager]);

    const listed = (await (
      await call(app, 'GET', '/api/admin/users', { cookie: admin.cookie })
    ).json()) as { items: { id: string; jobTitle: string | null }[] };
    expect(listed.items.find((item) => item.id === person.user.id)?.jobTitle).toBe('Producer');

    const bids = await call(app, 'GET', '/api/bids', { cookie: person.cookie });
    expect(bids.status).toBe(404);

    const rejected = await call(app, 'PUT', `/api/admin/access/users/${person.user.id}/roles`, {
      cookie: admin.cookie,
      json: {
        roleIds: ['role_missing'],
        reason: 'Set the desk',
        jobTitle: 'Director',
      },
    });
    expect(rejected.status).toBe(400);
    const again = (await (
      await call(app, 'GET', '/api/admin/users', { cookie: admin.cookie })
    ).json()) as { items: { id: string; jobTitle: string | null }[] };
    expect(again.items.find((item) => item.id === person.user.id)?.jobTitle).toBe('Producer');
  });
});
