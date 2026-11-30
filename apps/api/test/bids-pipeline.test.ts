import { env } from 'cloudflare:test';
import type { SpotlightRevClient } from '@vision/core';
import { connections, settingsRepo } from '@vision/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testConfig, testDeps } from './helpers.js';
import { knowledgeForm } from './knowledge-helpers.js';

const SECRET = 'x'.repeat(24);
const RFP =
  'Buyer: TEST Harbour\nNeed: A warehouse delivery plan for TEST Harbour\nScope: One region\n';

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM settings WHERE key = 'bid-model-key'`),
    env.DB.prepare(`DELETE FROM mcp_connections WHERE lower(name) LIKE '%spotlight%'`),
    env.DB.prepare('DELETE FROM bid_shares'),
    env.DB.prepare('DELETE FROM bid_fields'),
    env.DB.prepare('DELETE FROM bids'),
    env.DB.prepare('DELETE FROM audit_log'),
  ]);
});

function rfp(fields: Record<string, string>) {
  return knowledgeForm(new TextEncoder().encode(RFP), 'harbour-rfp.txt', fields);
}

describe('bid model key', () => {
  it('keeps a provider key on the server and leaves an empty key on the current path', async () => {
    const config = testConfig();
    config.secrets = { ...config.secrets, mcpCredentialKey: 'k'.repeat(32) };
    const deps = testDeps({ config });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');

    expect((await call(app, 'GET', '/api/bids/model-key')).status).toBe(401);
    expect((await call(app, 'GET', '/api/bids/model-key', { cookie: member.cookie })).status).toBe(
      404,
    );

    const empty = await call(app, 'GET', '/api/bids/model-key', { cookie: admin.cookie });
    expect(await empty.json()).toEqual({ saved: false, provider: null });

    const missing = await call(app, 'PUT', '/api/bids/model-key', {
      cookie: admin.cookie,
      json: { provider: 'other', key: SECRET },
    });
    expect(missing.status).toBe(400);

    const saved = await call(app, 'PUT', '/api/bids/model-key', {
      cookie: admin.cookie,
      json: { provider: 'gemini', key: SECRET },
    });
    expect(saved.status).toBe(200);
    const savedBody = JSON.stringify(await saved.json());
    expect(savedBody).toBe('{"saved":true,"provider":"gemini"}');
    expect(savedBody).not.toContain(SECRET);

    const stored = JSON.stringify(await settingsRepo.get(deps.db, 'bid-model-key'));
    expect(stored).toContain('gemini');
    expect(stored).not.toContain(SECRET);

    const audit = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'bid.model'`,
    ).all<{ metadata: string }>();
    const auditText = JSON.stringify(audit.results);
    expect(auditText).toContain('gemini');
    expect(auditText).not.toContain(SECRET);

    const again = await call(app, 'GET', '/api/bids/model-key', { cookie: admin.cookie });
    expect(JSON.stringify(await again.json())).toBe('{"saved":true,"provider":"gemini"}');

    const drafted = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: rfp({ title: 'Harbour', company: 'mantu' }),
    });
    expect(drafted.status).toBe(201);
    const draft = (await drafted.json()) as {
      fields: { id: string; status: string; value: string }[];
      pastWork: { origin: string; note: string; title: string };
    };
    const body = JSON.stringify(draft);
    expect(body).not.toContain(SECRET);
    expect(draft.fields.find((field) => field.id === 'buyer')).toMatchObject({
      status: 'filled',
      value: 'TEST Harbour',
    });
    expect(draft.pastWork.origin).toBe('local-sample');
    expect(draft.pastWork.note).toContain('Spotlight Rev is not connected');
    expect(draft.pastWork.title).toBe('The operations review, watched before the bid');

    const cleared = await call(app, 'PUT', '/api/bids/model-key', {
      cookie: admin.cookie,
      json: { provider: 'gemini', key: '   ' },
    });
    expect(await cleared.json()).toEqual({ saved: false, provider: null });
    const after = await call(app, 'GET', '/api/bids/model-key', { cookie: admin.cookie });
    expect(await after.json()).toEqual({ saved: false, provider: null });
  });

  it('refuses a key when the server cannot seal one', async () => {
    const config = testConfig();
    config.secrets = { ...config.secrets, mcpCredentialKey: null };
    const app = testApp({ config });
    const admin = await signedIn(testDeps({ config }), 'admin');
    const refused = await call(app, 'PUT', '/api/bids/model-key', {
      cookie: admin.cookie,
      json: { provider: 'anthropic', key: SECRET },
    });
    expect(refused.status).toBe(503);
    expect(JSON.stringify(await refused.json())).not.toContain(SECRET);
  });
});

describe('dropped RFP past work', () => {
  it('builds from the local sample until a client returns work', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: rfp({ title: 'Harbour', company: 'amaris' }),
    });
    expect(created.status).toBe(201);
    const draft = (await created.json()) as {
      pastWork: { origin: string; title: string; work: string[]; note: string };
    };
    expect(draft.pastWork.origin).toBe('local-sample');
    expect(draft.pastWork.title).toBe('Customer films stay in the room');
    expect(draft.pastWork.work.join(' ')).toContain('Amaris is part of Mantu');
    expect(draft.pastWork.work.join(' ')).not.toContain('Montu');
    expect(draft.pastWork.note).not.toBe('Stories on this page were pulled from Spotlight Rev.');
  });

  it('uses a plugged-in Spotlight Rev client and does not invent one', async () => {
    let asked = '';
    const client: SpotlightRevClient = {
      successStories: (customer) => {
        asked = customer;
        return Promise.resolve([
          {
            id: 'rev-1',
            title: 'From Spotlight Rev',
            summary: 'Pulled for this bid.',
            outcome: 'Cited.',
            work: ['The engagement Spotlight Rev returned.'],
            video: { src: '/from-spotlight.mp4', title: 'Spotlight film' },
          },
        ]);
      },
    };
    const deps = testDeps({ spotlight: client });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: rfp({ title: 'Harbour', company: 'mantu' }),
    });
    const draft = (await created.json()) as { pastWork: { origin: string; title: string } };
    expect(asked).toBe('mantu');
    expect(draft.pastWork.origin).toBe('spotlight-rev');
    expect(draft.pastWork.title).toBe('From Spotlight Rev');
  });

  it('keeps the local sample when a connected row has no client', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await connections.insertConnection(deps.db, {
      name: 'Spotlight Rev',
      description: 'Saved connection with no client in this process',
      serverType: 'other',
      serverUrl: 'https://wiki.example.com/mcp',
      status: 'connected',
      dataSources: ['case_studies'],
      allowedUses: ['knowledge_ingestion'],
      responsibleUserId: admin.user.id,
      credentialCiphertext: 'sealed-not-a-token',
      actorId: admin.user.id,
      at: 1_700_000_000_000,
    });
    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: rfp({ title: 'Harbour', company: 'mantu' }),
    });
    const draft = (await created.json()) as { pastWork: { origin: string; note: string } };
    const body = JSON.stringify(draft);
    expect(draft.pastWork.origin).toBe('local-sample');
    expect(draft.pastWork.note).toContain('no client for it yet');
    expect(draft.pastWork.note).not.toContain(
      'Stories on this page were pulled from Spotlight Rev.',
    );
    expect(body).not.toContain('wiki.example.com');
    expect(body).not.toContain('sealed-not-a-token');
  });

  it('does not claim a pull when the client fails', async () => {
    const client: SpotlightRevClient = {
      successStories: () => Promise.reject(new Error('down')),
    };
    const deps = testDeps({ spotlight: client });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: rfp({ title: 'Harbour', company: 'mantu' }),
    });
    const draft = (await created.json()) as {
      pastWork: { origin: string; note: string; title: string };
    };
    expect(draft.pastWork.origin).toBe('local-sample');
    expect(draft.pastWork.note).toContain('did not return work');
    expect(draft.pastWork.title).toBe('The operations review, watched before the bid');
  });
});
