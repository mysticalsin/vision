import { env } from 'cloudflare:test';
import { sealCredential } from '@vision/cf';
import type { McpCall, McpCallResult, McpProbeResult, SpotlightRevClient } from '@vision/core';
import { newId } from '@vision/core';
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
    expect(draft.pastWork.note).toBe('Nothing was pulled. The proposal uses the local sample.');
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
    expect(draft.pastWork.note).toContain('Nothing was pulled');
    expect(draft.pastWork.note).not.toContain(
      'Stories on this page were pulled from Spotlight Rev.',
    );
    expect(draft.pastWork.title).toBe('The operations review, watched before the bid');
  });
});

const SPOTLIGHT_TOKEN = 'synthetic-spotlight-token-0123456789';
const SPOTLIGHT_URL = 'https://wiki.example.com/mcp';
const DOCUMENT_URL = 'https://docs.example/warehouse.pdf';

class RecordingCall {
  readonly calls: McpCall[] = [];
  result: McpCallResult = { outcome: 'failed', errorClass: 'unreachable' };
  async probe(): Promise<McpProbeResult> {
    return { outcome: 'success', tools: ['spotlight_ref'], elapsedMs: 1 };
  }
  async call(input: McpCall): Promise<McpCallResult> {
    this.calls.push(input);
    return this.result;
  }
}

function referencePayload() {
  return {
    outcome: 'success' as const,
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            mode: 'semantic',
            references: [
              {
                id: 'r1',
                title: 'Warehouse cutover',
                description: 'One region went live.',
                industry: 'logistics',
                valueEur: 12,
                usageCount: 2,
                documentUrl: DOCUMENT_URL,
                tags: ['ops'],
                scoreBps: 8000,
              },
              {
                id: 'r2',
                title: 'Second reference',
                description: null,
                industry: null,
                valueEur: null,
                usageCount: 0,
                documentUrl: null,
                tags: [],
                scoreBps: 1000,
              },
            ],
          }),
        },
      ],
    },
  };
}

async function saveSpotlight(
  deps: ReturnType<typeof testDeps>,
  adminId: string,
  name: string,
  status: 'connected' | 'not_connected',
  tools: string[],
) {
  const key = deps.config.secrets.mcpCredentialKey;
  if (!key) throw new Error('the test binding sets MCP_CREDENTIAL_KEY');
  const id = newId(1_700_000_000_000);
  await connections.insertConnection(deps.db, {
    id,
    name,
    description: 'Saved Spotlight connection',
    serverType: 'other',
    serverUrl: SPOTLIGHT_URL,
    status,
    dataSources: ['case_studies'],
    allowedUses: ['knowledge_ingestion'],
    responsibleUserId: adminId,
    credentialCiphertext: await sealCredential(key, id, SPOTLIGHT_TOKEN),
    actorId: adminId,
    at: 1_700_000_000_000,
  });
  await connections.setConnectionStatus(deps.db, id, {
    status,
    at: 1_700_000_000_001,
    actorId: adminId,
    tools,
  });
  await env.DB.prepare('DELETE FROM mcp_allowlist WHERE origin = ?')
    .bind('https://wiki.example.com')
    .run();
  await connections.addAllowlist(deps.db, {
    origin: 'https://wiki.example.com',
    actorId: adminId,
    at: 1_700_000_000_000,
  });
}

describe('Spotlight Ref past work', () => {
  it('cites references from a connected Spotlight Ref row and does not film the document', async () => {
    const mcp = new RecordingCall();
    mcp.result = referencePayload();
    const deps = testDeps({ mcp });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await saveSpotlight(deps, admin.user.id, 'Spotlight Ref', 'connected', ['spotlight_ref']);
    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: rfp({ title: 'Harbour', company: 'mantu' }),
    });
    const draft = (await created.json()) as {
      pastWork: { origin: string; note: string; title: string; summary: string; work: string[] };
    };
    const body = JSON.stringify(draft);
    expect(mcp.calls).toHaveLength(1);
    expect(mcp.calls[0]).toMatchObject({
      serverUrl: SPOTLIGHT_URL,
      token: SPOTLIGHT_TOKEN,
      name: 'spotlight_ref',
      args: { query: 'mantu' },
    });
    expect(mcp.calls[0]?.allowlist).toContain('https://wiki.example.com');
    expect(draft.pastWork.origin).toBe('spotlight-rev');
    expect(draft.pastWork.note).toBe('These citations were pulled from Spotlight Ref.');
    expect(draft.pastWork.work).toEqual([
      'Warehouse cutover. One region went live.',
      'Second reference',
    ]);
    expect(body).not.toContain(SPOTLIGHT_TOKEN);
    expect(body).not.toContain(SPOTLIGHT_URL);
    expect(body).not.toContain(DOCUMENT_URL);
    expect(body).not.toContain('Stories on this page were pulled from Spotlight Rev.');
  });

  it('accepts a row named Spotlight Rev when the stored tool is spotlight_ref', async () => {
    const mcp = new RecordingCall();
    mcp.result = referencePayload();
    const deps = testDeps({ mcp });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await saveSpotlight(deps, admin.user.id, 'Spotlight Rev', 'connected', ['spotlight_ref']);
    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: rfp({ title: 'Harbour', company: 'amaris' }),
    });
    const draft = (await created.json()) as { pastWork: { origin: string; work: string[] } };
    expect(mcp.calls[0]?.args).toEqual({ query: 'amaris' });
    expect(mcp.calls[0]?.name).toBe('spotlight_ref');
    expect(draft.pastWork.origin).toBe('spotlight-rev');
    expect(draft.pastWork.work[0]).toBe('Warehouse cutover. One region went live.');
  });

  it('stays on the local sample when the tool is missing, the call fails, or the list is empty', async () => {
    const missing = new RecordingCall();
    const deps = testDeps({ mcp: missing });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await saveSpotlight(deps, admin.user.id, 'Spotlight Ref', 'connected', ['search']);
    const created = await app.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: admin.cookie },
      body: rfp({ title: 'Harbour', company: 'amaris' }),
    });
    const draft = (await created.json()) as {
      pastWork: { origin: string; note: string; title: string; work: string[] };
    };
    expect(missing.calls).toHaveLength(0);
    expect(draft.pastWork.origin).toBe('local-sample');
    expect(draft.pastWork.note).toBe('Nothing was pulled. The proposal uses the local sample.');
    expect(draft.pastWork.title).toBe('Customer films stay in the room');
    expect(draft.pastWork.work.join(' ')).toContain('Amaris is part of Mantu');
    expect(JSON.stringify(draft)).not.toContain('Stories on this page were pulled');

    await env.DB.prepare(`DELETE FROM mcp_connections WHERE lower(name) LIKE '%spotlight%'`).run();
    const failed = new RecordingCall();
    const failedDeps = testDeps({ mcp: failed });
    const failedApp = testApp(failedDeps);
    const failedAdmin = await signedIn(failedDeps, 'admin');
    await saveSpotlight(failedDeps, failedAdmin.user.id, 'Spotlight Ref', 'connected', [
      'spotlight_ref',
    ]);
    const failedDraft = await failedApp.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: failedAdmin.cookie },
      body: rfp({ title: 'Harbour', company: 'mantu' }),
    });
    const failedBody = (await failedDraft.json()) as {
      pastWork: { origin: string; note: string; title: string };
    };
    expect(failed.calls).toHaveLength(1);
    expect(failedBody.pastWork.origin).toBe('local-sample');
    expect(failedBody.pastWork.note).toBe(
      'Nothing was pulled. The proposal uses the local sample.',
    );
    expect(failedBody.pastWork.title).toBe('The operations review, watched before the bid');

    await env.DB.prepare(`DELETE FROM mcp_connections WHERE lower(name) LIKE '%spotlight%'`).run();
    const empty = new RecordingCall();
    empty.result = { outcome: 'success', result: { references: [] } };
    const emptyDeps = testDeps({ mcp: empty });
    const emptyApp = testApp(emptyDeps);
    const emptyAdmin = await signedIn(emptyDeps, 'admin');
    await saveSpotlight(emptyDeps, emptyAdmin.user.id, 'Spotlight Ref', 'connected', [
      'spotlight_ref',
    ]);
    const emptyDraft = await emptyApp.request(`${ORIGIN}/api/bids`, {
      method: 'POST',
      headers: { ...csrfHeaders, Cookie: emptyAdmin.cookie },
      body: rfp({ title: 'Harbour', company: 'mantu' }),
    });
    const emptyBody = (await emptyDraft.json()) as {
      pastWork: { origin: string; note: string; title: string; work: string[] };
    };
    expect(empty.calls).toHaveLength(1);
    expect(emptyBody.pastWork.origin).toBe('local-sample');
    expect(emptyBody.pastWork.note).toBe('Nothing was pulled. The proposal uses the local sample.');
    expect(emptyBody.pastWork.title).toBe('The operations review, watched before the bid');
    expect(JSON.stringify(emptyBody)).not.toContain(DOCUMENT_URL);
  });
});
