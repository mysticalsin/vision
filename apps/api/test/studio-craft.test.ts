import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { CINEMATIC_LANDING_SKILL_ID } from '@vision/core';
import { call, signedIn, testApp, testConfig, testDeps } from './helpers.js';

const SECRET = 'synthetic-higgsfield-secret-never-shown';

async function resetDb() {
  await env.DB.batch(
    ['audit_log', 'settings', 'sessions', 'users'].map((table) =>
      env.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
}

beforeEach(resetDb);

describe('studio craft skills', () => {
  it('keeps skill CRUD behind sign-in and the bid section', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');

    expect((await call(app, 'GET', '/api/landing-pages/studio/skills')).status).toBe(401);
    expect(
      (await call(app, 'GET', '/api/landing-pages/studio/skills', { cookie: member.cookie }))
        .status,
    ).toBe(404);

    const listed = await call(app, 'GET', '/api/landing-pages/studio/skills', {
      cookie: admin.cookie,
    });
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      activeId: string;
      skills: { id: string; builtin: boolean }[];
    };
    expect(body.activeId).toBe(CINEMATIC_LANDING_SKILL_ID);
    expect(
      body.skills.some((skill) => skill.id === CINEMATIC_LANDING_SKILL_ID && skill.builtin),
    ).toBe(true);
  });

  it('adds, selects, and removes a custom skill without overwriting the builtin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const invalid = await call(app, 'PUT', '/api/landing-pages/studio/skills', {
      cookie: admin.cookie,
      json: { add: { name: 'x', prompt: 'short' } },
    });
    expect(invalid.status).toBe(400);

    const added = await call(app, 'PUT', '/api/landing-pages/studio/skills', {
      cookie: admin.cookie,
      json: { add: { name: 'Harbour brief', prompt: 'Shorter headlines and a dockside close.' } },
    });
    expect(added.status).toBe(200);
    const addedBody = (await added.json()) as {
      activeId: string;
      skills: { id: string; name: string; builtin: boolean }[];
    };
    const custom = addedBody.skills.find((skill) => !skill.builtin);
    expect(custom?.name).toBe('Harbour brief');
    expect(addedBody.skills.some((skill) => skill.id === CINEMATIC_LANDING_SKILL_ID)).toBe(true);

    const selected = await call(app, 'PUT', '/api/landing-pages/studio/skills', {
      cookie: admin.cookie,
      json: { activeId: custom?.id },
    });
    expect(selected.status).toBe(200);
    expect(((await selected.json()) as { activeId: string }).activeId).toBe(custom?.id);

    const removed = await call(app, 'PUT', '/api/landing-pages/studio/skills', {
      cookie: admin.cookie,
      json: { removeId: custom?.id },
    });
    expect(removed.status).toBe(200);
    const removedBody = (await removed.json()) as {
      activeId: string;
      skills: { id: string; builtin: boolean }[];
    };
    expect(removedBody.activeId).toBe(CINEMATIC_LANDING_SKILL_ID);
    expect(removedBody.skills.every((skill) => skill.builtin)).toBe(true);
  });
});

describe('studio Higgsfield credentials', () => {
  it('stores a sealed key id and never returns the secret', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const empty = await call(app, 'GET', '/api/landing-pages/studio/higgsfield', {
      cookie: admin.cookie,
    });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ connected: false, source: null, keyId: null });

    const invalid = await call(app, 'PUT', '/api/landing-pages/studio/higgsfield', {
      cookie: admin.cookie,
      json: { keyId: 'ab', secret: 'short' },
    });
    expect(invalid.status).toBe(400);

    const saved = await call(app, 'PUT', '/api/landing-pages/studio/higgsfield', {
      cookie: admin.cookie,
      json: { keyId: 'hf_test_key_01', secret: SECRET },
    });
    expect(saved.status).toBe(200);
    const savedBody = await saved.json();
    expect(savedBody).toEqual({ connected: true, source: 'studio', keyId: 'hf_test_key_01' });
    expect(JSON.stringify(savedBody)).not.toContain(SECRET);

    const listed = await call(app, 'GET', '/api/landing-pages/studio/higgsfield', {
      cookie: admin.cookie,
    });
    const listedBody = await listed.json();
    expect(listedBody).toEqual({
      connected: true,
      source: 'studio',
      keyId: 'hf_test_key_01',
    });
    expect(JSON.stringify(listedBody)).not.toContain(SECRET);

    const audits = await env.DB.prepare('SELECT action, metadata FROM audit_log').all<{
      action: string;
      metadata: string | null;
    }>();
    expect(JSON.stringify(audits.results)).not.toContain(SECRET);
  });

  it('refuses to save a key when sealing is unavailable', async () => {
    const config = testConfig();
    config.secrets.mcpCredentialKey = null;
    const deps = testDeps({ config });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const saved = await call(app, 'PUT', '/api/landing-pages/studio/higgsfield', {
      cookie: admin.cookie,
      json: { keyId: 'hf_test_key_01', secret: SECRET },
    });
    expect(saved.status).toBe(503);
    expect(JSON.stringify(await saved.json())).not.toContain(SECRET);
  });

  it('rejects generation without a connection and blocks a private still URL', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');

    const disconnected = await call(app, 'POST', '/api/landing-pages/studio/higgsfield/generate', {
      cookie: admin.cookie,
      json: { kind: 'image', prompt: 'A dusk harbour skyline.' },
    });
    expect(disconnected.status).toBe(400);

    expect(
      (
        await call(app, 'PUT', '/api/landing-pages/studio/higgsfield', {
          cookie: admin.cookie,
          json: { keyId: 'hf_test_key_01', secret: SECRET },
        })
      ).status,
    ).toBe(200);

    const privateStill = await call(app, 'POST', '/api/landing-pages/studio/higgsfield/generate', {
      cookie: admin.cookie,
      json: {
        kind: 'video',
        prompt: 'A dusk harbour skyline.',
        imageUrl: 'https://127.0.0.1/still.png',
      },
    });
    expect(privateStill.status).toBe(400);
    expect(await privateStill.json()).toMatchObject({
      error: { message: 'A clip needs a still to start from.' },
    });

    const bogusId = await call(
      app,
      'GET',
      '/api/landing-pages/studio/higgsfield/generate/not-a-request-id',
      { cookie: admin.cookie },
    );
    expect(bogusId.status).toBe(400);
    expect(await bogusId.json()).toMatchObject({
      error: { message: 'That generation does not exist.' },
    });
  });
});
