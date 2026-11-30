import { env } from 'cloudflare:test';
import { sealCredential } from '@vision/cf';
import type { McpCallResult, McpProbe, McpProbeResult, McpTransport } from '@vision/core';
import { connections } from '@vision/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { call, ORIGIN, signedIn, testApp, testConfig, testDeps } from './helpers.js';

const TOKEN = 'synthetic-token-never-shown-0123456789';
const AT = 1_700_000_000_000;

class ScriptedTransport implements McpTransport {
  calls: McpProbe[] = [];
  result: McpProbeResult = {
    outcome: 'success',
    tools: ['search', 'read'],
    elapsedMs: 840,
  };
  during: ((input: McpProbe) => Promise<void>) | null = null;
  async probe(input: McpProbe): Promise<McpProbeResult> {
    this.calls.push(input);
    if (this.during) await this.during(input);
    return this.result;
  }

  async call(): Promise<McpCallResult> {
    return { outcome: 'failed', errorClass: 'unreachable' };
  }
}

function noToken(value: unknown) {
  expect(JSON.stringify(value)).not.toContain(TOKEN);
}

async function auditText(): Promise<string> {
  const rows = await env.DB.prepare('SELECT action, metadata FROM audit_log').all<{
    action: string;
    metadata: string | null;
  }>();
  return JSON.stringify(rows.results);
}

describe('GET /api/admin/connections', () => {
  beforeEach(async () => {
    await env.DB.batch(
      [
        'mcp_test_results',
        'mcp_connections',
        'mcp_allowlist',
        'audit_log',
        'sessions',
        'users',
      ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    );
  });

  it('returns an empty list to an admin, 403 to a member, and no token field', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');
    const empty = await call(app, 'GET', '/api/admin/connections', { cookie: admin.cookie });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ items: [] });
    const denied = await call(app, 'GET', '/api/admin/connections', { cookie: member.cookie });
    expect(denied.status).toBe(403);
    noToken(await denied.json());
  });

  it('returns one synthetic row and does not include the token or the ciphertext', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const key = deps.config.secrets.mcpCredentialKey;
    if (key === null) throw new Error('the test binding sets MCP_CREDENTIAL_KEY');
    const sealed = await sealCredential(key, 'row-for-list', TOKEN);
    await connections.insertConnection(deps.db, {
      name: 'Example wiki',
      description: 'Synthetic wiki for tests',
      serverType: 'outline',
      serverUrl: 'https://wiki.example.com/mcp',
      status: 'not_connected',
      dataSources: ['case_studies'],
      allowedUses: ['meeting_prep'],
      responsibleUserId: admin.user.id,
      credentialCiphertext: sealed,
      actorId: admin.user.id,
      at: AT,
    });
    const res = await call(app, 'GET', '/api/admin/connections', { cookie: admin.cookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { credential: unknown; status: string }[] };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.status).toBe('not_connected');
    expect(body.items[0]?.credential).toEqual({ set: true, setAt: AT });
    noToken(body);
    expect(JSON.stringify(body)).not.toContain(sealed);
  });
});

describe('allowlist and create', () => {
  let transport: ScriptedTransport;

  beforeEach(async () => {
    transport = new ScriptedTransport();
    await env.DB.batch(
      [
        'mcp_test_results',
        'mcp_connections',
        'mcp_allowlist',
        'audit_log',
        'sessions',
        'users',
      ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    );
  });

  function app() {
    const deps = testDeps({ mcp: transport });
    return { deps, app: testApp(deps) };
  }

  it('rejects a server URL with userinfo, a query, or a fragment and stores nothing', async () => {
    const ctx = app();
    const admin = await signedIn(ctx.deps, 'admin');
    expect(
      (
        await call(ctx.app, 'POST', '/api/admin/connections/allowlist', {
          cookie: admin.cookie,
          json: { origin: 'https://wiki.example.com' },
        })
      ).status,
    ).toBe(201);
    const bad = [
      'https://@wiki.example.com/mcp',
      'https://wiki.example.com/mcp?',
      'https://wiki.example.com/mcp#',
      'https://user:secret@wiki.example.com/mcp',
      'https://wiki.example.com/mcp?token=secret',
      'https://wiki.example.com/mcp#secret',
    ];
    for (const [index, serverUrl] of bad.entries()) {
      const res = await call(ctx.app, 'POST', '/api/admin/connections', {
        cookie: admin.cookie,
        json: { ...connectionBody(admin.user.id), serverUrl, name: `Bad URL ${index}` },
      });
      expect(res.status, serverUrl).toBe(400);
      const text = await res.text();
      expect(text).not.toContain('secret');
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(serverUrl);
    }
    const rows = await env.DB.prepare('SELECT server_url FROM mcp_connections').all<{
      server_url: string;
    }>();
    expect(rows.results).toEqual([]);
    const audit = await auditText();
    expect(audit).not.toContain('secret');
    expect(audit).not.toContain('mcp?');
    expect(audit).not.toContain('mcp#');
    expect(audit).not.toContain('@wiki');
  });

  it('rejects create while the allowlist is empty and does not call the transport', async () => {
    const ctx = app();
    const admin = await signedIn(ctx.deps, 'admin');
    const res = await call(ctx.app, 'POST', '/api/admin/connections', {
      cookie: admin.cookie,
      json: connectionBody(admin.user.id),
    });
    expect(res.status).toBe(400);
    expect(transport.calls).toHaveLength(0);
    noToken(await res.json());
  });

  it('creates a read-only connection on an allowlisted origin and keeps the token out of the response and the audit log', async () => {
    const ctx = app();
    const admin = await signedIn(ctx.deps, 'admin');
    const added = await call(ctx.app, 'POST', '/api/admin/connections/allowlist', {
      cookie: admin.cookie,
      json: { origin: 'https://wiki.example.com' },
    });
    expect(added.status).toBe(201);
    const res = await call(ctx.app, 'POST', '/api/admin/connections', {
      cookie: admin.cookie,
      json: connectionBody(admin.user.id),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { status: string; credential: unknown; permission: string };
    expect(body.status).toBe('not_connected');
    expect(body.permission).toBe('read_only');
    expect(body.credential).toEqual({ set: true, setAt: AT });
    noToken(body);
    const log = await auditText();
    expect(log).toContain('connection.create');
    expect(log).toContain('connection.allowlist_add');
    expect(log).not.toContain(TOKEN);
  });

  it('rejects a permission other than read-only', async () => {
    const ctx = app();
    const admin = await signedIn(ctx.deps, 'admin');
    await call(ctx.app, 'POST', '/api/admin/connections/allowlist', {
      cookie: admin.cookie,
      json: { origin: 'https://wiki.example.com' },
    });
    const res = await call(ctx.app, 'POST', '/api/admin/connections', {
      cookie: admin.cookie,
      json: { ...connectionBody(admin.user.id), permission: 'write' },
    });
    expect(res.status).toBe(400);
    noToken(await res.json());
  });
});

describe('enable, disable, and test', () => {
  let transport: ScriptedTransport;

  beforeEach(async () => {
    transport = new ScriptedTransport();
    await env.DB.batch(
      [
        'mcp_test_results',
        'mcp_connections',
        'mcp_allowlist',
        'audit_log',
        'sessions',
        'users',
      ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    );
  });

  async function ready() {
    const deps = testDeps({ mcp: transport, clock: { now: () => AT } });
    const app = createApp(deps);
    const admin = await signedIn(deps, 'admin');
    expect(
      (
        await call(app, 'POST', '/api/admin/connections/allowlist', {
          cookie: admin.cookie,
          json: { origin: 'https://wiki.example.com' },
        })
      ).status,
    ).toBe(201);
    const created = await call(app, 'POST', '/api/admin/connections', {
      cookie: admin.cookie,
      json: connectionBody(admin.user.id),
    });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    return { app, admin, id, deps };
  }

  it('records a successful tool list with milliseconds and not-returned attribution', async () => {
    const { app, admin, id } = await ready();
    const res = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      connection: { status: string };
      result: {
        elapsedMs: number;
        outcome: string;
        toolNames: string[];
        attribution: { title: null; missing: string[] };
      };
    };
    expect(body.connection.status).toBe('connected');
    expect(body.result.outcome).toBe('success');
    expect(body.result.elapsedMs).toBe(840);
    expect(body.result.toolNames).toEqual(['search', 'read']);
    expect(body.result.attribution.title).toBeNull();
    expect(body.result.attribution.missing).toContain('title');
    noToken(body);
    expect(transport.calls).toHaveLength(1);
    const log = await auditText();
    expect(log).toContain('connection.test');
    expect(log).not.toContain(TOKEN);
  });

  it('maps an unauthenticated result and a timeout without calling a rejected host', async () => {
    const { app, admin, id } = await ready();
    transport.result = { outcome: 'unauthenticated', errorClass: 'unauthenticated', elapsedMs: 40 };
    const denied = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    expect(((await denied.json()) as { connection: { status: string } }).connection.status).toBe(
      'expired_credentials',
    );

    await call(app, 'POST', `/api/admin/connections/${id}/enable`, { cookie: admin.cookie });
    transport.result = { outcome: 'failed', errorClass: 'timeout', elapsedMs: 10_000 };
    const timed = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    const timedBody = (await timed.json()) as {
      connection: { status: string; lastErrorClass: string };
      result: { elapsedMs: number; errorClass: string };
    };
    expect(timedBody.connection.status).toBe('connection_error');
    expect(timedBody.result.errorClass).toBe('timeout');
    expect(timedBody.result.elapsedMs).toBe(10_000);

    const off = await call(app, 'PATCH', `/api/admin/connections/${id}`, {
      cookie: admin.cookie,
      json: { serverUrl: 'https://evil.example.com/mcp' },
    });
    expect(off.status).toBe(400);
    const before = transport.calls.length;
    await env.DB.prepare('UPDATE mcp_connections SET server_url = ? WHERE id = ?')
      .bind('https://evil.example.com/mcp', id)
      .run();
    const rejected = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    expect(rejected.status).toBe(200);
    expect(transport.calls).toHaveLength(before);
    const rejectedBody = (await rejected.json()) as {
      connection: { lastErrorClass: string };
      result: { errorClass: string };
    };
    expect(rejectedBody.result.errorClass).toBe('off_allowlist');
    expect(rejectedBody.connection.lastErrorClass).toBe('off_allowlist');
    noToken(rejectedBody);
  });

  it('disables, rejects a test while disabled, and enable returns to Not connected', async () => {
    const { app, admin, id } = await ready();
    const disabled = await call(app, 'POST', `/api/admin/connections/${id}/disable`, {
      cookie: admin.cookie,
    });
    expect(((await disabled.json()) as { status: string }).status).toBe('disabled');
    const before = transport.calls.length;
    const blocked = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    expect(blocked.status).toBe(409);
    expect(transport.calls).toHaveLength(before);
    const enabled = await call(app, 'POST', `/api/admin/connections/${id}/enable`, {
      cookie: admin.cookie,
    });
    expect(((await enabled.json()) as { status: string }).status).toBe('not_connected');
    const again = await call(app, 'POST', `/api/admin/connections/${id}/enable`, {
      cookie: admin.cookie,
    });
    expect(again.status).toBe(409);
  });

  it('does not write a stale Connected status if the connection is disabled during the test', async () => {
    const { app, admin, id } = await ready();
    transport.during = async () => {
      const disabled = await call(app, 'POST', `/api/admin/connections/${id}/disable`, {
        cookie: admin.cookie,
      });
      expect(disabled.status).toBe(200);
    };
    const res = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    expect(res.status).toBe(409);
    const listed = (await (
      await call(app, 'GET', '/api/admin/connections', { cookie: admin.cookie })
    ).json()) as { items: { id: string; status: string }[] };
    expect(listed.items.find((item) => item.id === id)?.status).toBe('disabled');
    noToken(await res.json());
  });

  it('keeps the last successful tools when a later test fails, and reports a permission failure', async () => {
    const { app, admin, id } = await ready();
    const ok = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    expect(((await ok.json()) as { connection: { tools: string[] } }).connection.tools).toEqual([
      'search',
      'read',
    ]);
    transport.result = { outcome: 'failed', errorClass: 'permission', elapsedMs: 20 };
    const denied = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    const body = (await denied.json()) as {
      connection: { status: string; tools: string[] };
      result: { permissionIssue: boolean; authIssue: boolean; errorClass: string };
    };
    expect(body.connection.status).toBe('connection_error');
    expect(body.connection.tools).toEqual(['search', 'read']);
    expect(body.result.permissionIssue).toBe(true);
    expect(body.result.authIssue).toBe(false);
    expect(body.result.errorClass).toBe('permission');
  });

  it('leaves Connected when the server URL changes or its origin leaves the allowlist', async () => {
    const { app, admin, id } = await ready();
    expect(
      (
        await call(app, 'POST', '/api/admin/connections/allowlist', {
          cookie: admin.cookie,
          json: { origin: 'https://other.example.com' },
        })
      ).status,
    ).toBe(201);
    const connected = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    expect(((await connected.json()) as { connection: { status: string } }).connection.status).toBe(
      'connected',
    );
    const moved = await call(app, 'PATCH', `/api/admin/connections/${id}`, {
      cookie: admin.cookie,
      json: { serverUrl: 'https://other.example.com/mcp' },
    });
    const afterUrl = (await moved.json()) as { status: string; tools: string[] };
    expect(afterUrl.status).toBe('not_connected');
    expect(afterUrl.tools).toEqual([]);
    const log = await auditText();
    expect(log).toContain('https://wiki.example.com/mcp');
    expect(log).toContain('https://other.example.com/mcp');
    const tested = await call(app, 'POST', `/api/admin/connections/${id}/test`, {
      cookie: admin.cookie,
    });
    expect(((await tested.json()) as { connection: { status: string } }).connection.status).toBe(
      'connected',
    );
    const removed = await call(
      app,
      'DELETE',
      `/api/admin/connections/allowlist/${encodeURIComponent('https://other.example.com')}`,
      { cookie: admin.cookie },
    );
    expect(removed.status).toBe(204);
    const listed = (await (
      await call(app, 'GET', '/api/admin/connections', { cookie: admin.cookie })
    ).json()) as { items: { id: string; status: string; tools: string[] }[] };
    const item = listed.items.find((row) => row.id === id);
    expect(item?.status).toBe('connection_error');
    expect(item?.tools).toEqual([]);
  });

  async function statusOf(
    app: Awaited<ReturnType<typeof ready>>['app'],
    admin: Awaited<ReturnType<typeof ready>>['admin'],
    id: string,
  ) {
    const listed = (await (
      await call(app, 'GET', '/api/admin/connections', { cookie: admin.cookie })
    ).json()) as { items: { id: string; status: string; serverUrl: string }[] };
    return listed.items.find((item) => item.id === id);
  }

  function disableDuring(
    app: Awaited<ReturnType<typeof ready>>['app'],
    admin: Awaited<ReturnType<typeof ready>>['admin'],
    id: string,
  ) {
    return async () => {
      const disabled = await call(app, 'POST', `/api/admin/connections/${id}/disable`, {
        cookie: admin.cookie,
      });
      expect(disabled.status).toBe(200);
      expect(((await disabled.json()) as { status: string }).status).toBe('disabled');
    };
  }

  it('does not let a credential replace undo a concurrent disable', async () => {
    const other = 'synthetic-token-other-value-0123456789';
    const { app, admin, id, deps } = await ready();
    deps.beforeConnectionWrite = disableDuring(app, admin, id);
    const replace = await call(app, 'PUT', `/api/admin/connections/${id}/credential`, {
      cookie: admin.cookie,
      json: { token: other },
    });
    expect(replace.status).toBe(409);
    expect((await statusOf(app, admin, id))?.status).toBe('disabled');
    expect(JSON.stringify(await replace.json())).not.toContain(other);
  });

  it('does not let a URL change undo a concurrent disable', async () => {
    const { app, admin, id, deps } = await ready();
    expect(
      (
        await call(app, 'POST', '/api/admin/connections/allowlist', {
          cookie: admin.cookie,
          json: { origin: 'https://other.example.com' },
        })
      ).status,
    ).toBe(201);
    deps.beforeConnectionWrite = disableDuring(app, admin, id);
    const patch = await call(app, 'PATCH', `/api/admin/connections/${id}`, {
      cookie: admin.cookie,
      json: { serverUrl: 'https://other.example.com/mcp' },
    });
    expect(patch.status).toBe(409);
    const after = await statusOf(app, admin, id);
    expect(after?.status).toBe('disabled');
    expect(after?.serverUrl).toBe('https://wiki.example.com/mcp');
  });

  it('does not let an allowlist removal undo a concurrent disable', async () => {
    const { app, admin, id, deps } = await ready();
    deps.beforeConnectionWrite = disableDuring(app, admin, id);
    const deletion = await call(
      app,
      'DELETE',
      `/api/admin/connections/allowlist/${encodeURIComponent('https://wiki.example.com')}`,
      { cookie: admin.cookie },
    );
    expect(deletion.status).toBe(204);
    expect((await statusOf(app, admin, id))?.status).toBe('disabled');
    const listed = (await (
      await call(app, 'GET', '/api/admin/connections/allowlist', { cookie: admin.cookie })
    ).json()) as { items: { origin: string }[] };
    expect(listed.items.map((row) => row.origin)).not.toContain('https://wiki.example.com');
  });

  it('retries an allowlist removal without a 404 once the connections are already moved', async () => {
    const { app, admin, id } = await ready();
    const path = `/api/admin/connections/allowlist/${encodeURIComponent('https://wiki.example.com')}`;
    const first = await call(app, 'DELETE', path, { cookie: admin.cookie });
    expect(first.status).toBe(204);
    expect((await statusOf(app, admin, id))?.status).toBe('connection_error');
    const retry = await call(app, 'DELETE', path, { cookie: admin.cookie });
    expect(retry.status).toBe(204);
    expect((await statusOf(app, admin, id))?.status).toBe('connection_error');
  });

  it('finishes an allowlist removal that already deleted the origin and does not leave a connection connected', async () => {
    const { app, admin, id } = await ready();
    await env.DB.prepare(`UPDATE mcp_connections SET status = 'connected' WHERE id = ?`)
      .bind(id)
      .run();
    await env.DB.prepare(`DELETE FROM mcp_allowlist WHERE origin = ?`)
      .bind('https://wiki.example.com')
      .run();
    const finish = await call(
      app,
      'DELETE',
      `/api/admin/connections/allowlist/${encodeURIComponent('https://wiki.example.com')}`,
      { cookie: admin.cookie },
    );
    expect(finish.status).toBe(204);
    const after = await statusOf(app, admin, id);
    expect(after?.status).not.toBe('connected');
    expect(after?.status).toBe('connection_error');
  });

  it('deletes a connection and its sealed token', async () => {
    const { app, admin, id, deps } = await ready();
    const member = await signedIn(deps, 'member');
    const denied = await call(app, 'DELETE', `/api/admin/connections/${id}`, {
      cookie: member.cookie,
    });
    expect(denied.status).toBe(403);
    const removed = await call(app, 'DELETE', `/api/admin/connections/${id}`, {
      cookie: admin.cookie,
    });
    expect(removed.status).toBe(204);
    expect(await statusOf(app, admin, id)).toBeUndefined();
    const stored = await env.DB.prepare(
      'SELECT credential_ciphertext FROM mcp_connections WHERE id = ?',
    )
      .bind(id)
      .all();
    expect(stored.results).toEqual([]);
    const audit = await auditText();
    expect(audit).toContain('connection.delete');
    expect(audit).not.toContain(TOKEN);
    const missing = await call(app, 'DELETE', `/api/admin/connections/${id}`, {
      cookie: admin.cookie,
    });
    expect(missing.status).toBe(404);
    const text = await missing.text();
    expect(text).not.toContain(TOKEN);
  });

  it('rejects active on PATCH because status is the source of truth', async () => {
    const { app, admin, id } = await ready();
    const res = await call(app, 'PATCH', `/api/admin/connections/${id}`, {
      cookie: admin.cookie,
      json: { active: false },
    });
    expect(res.status).toBe(400);
  });
});

describe('client-facing lock', () => {
  beforeEach(async () => {
    await env.DB.batch(
      [
        'mcp_test_results',
        'mcp_connections',
        'mcp_allowlist',
        'audit_log',
        'sessions',
        'users',
      ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    );
  });

  it('rejects client-facing and round-trips the selected data sources', async () => {
    const deps = testDeps({ clock: { now: () => AT } });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await call(app, 'POST', '/api/admin/connections/allowlist', {
      cookie: admin.cookie,
      json: { origin: 'https://wiki.example.com' },
    });
    const created = await call(app, 'POST', '/api/admin/connections', {
      cookie: admin.cookie,
      json: connectionBody(admin.user.id),
    });
    const id = ((await created.json()) as { id: string }).id;
    const turnedOn = await call(app, 'PATCH', `/api/admin/connections/${id}`, {
      cookie: admin.cookie,
      json: { clientFacingAllowed: true },
    });
    expect(turnedOn.status).toBe(400);
    const used = await call(app, 'PATCH', `/api/admin/connections/${id}`, {
      cookie: admin.cookie,
      json: { allowedUses: ['client_facing'] },
    });
    expect(used.status).toBe(400);
    const sources = await call(app, 'PATCH', `/api/admin/connections/${id}`, {
      cookie: admin.cookie,
      json: { dataSources: ['case_studies', 'recruitment'] },
    });
    expect(sources.status).toBe(200);
    const saved = (await sources.json()) as { dataSources: string[]; clientFacingAllowed: boolean };
    expect(saved.dataSources).toEqual(['case_studies', 'recruitment']);
    const row = await connections.findConnection(deps.db, id);
    expect(row?.clientFacingAllowed).toBe(false);
    expect(row?.dataSources).toEqual(['case_studies', 'recruitment']);
    noToken(saved);
  });

  it('has no public route that reads connections', async () => {
    const app = testApp();
    const res = await app.request(`${ORIGIN}/api/public/s/synthetic-token/connections`);
    expect(res.status).toBe(404);
  });
});

describe('unusable MCP_CREDENTIAL_KEY', () => {
  it('a short key and a key equal to SHARE_LINK_KEY boot, and MCP routes stay 503', async () => {
    const short = 'too-short';
    const shortConfig = testConfig({ MCP_CREDENTIAL_KEY: short });
    expect(shortConfig.secrets.mcpCredentialKey).toBeNull();
    const shortDeps = testDeps({ config: shortConfig });
    const shortApp = testApp(shortDeps);
    const shortAdmin = await signedIn(shortDeps, 'admin');
    expect((await call(shortApp, 'GET', '/api/public/meta')).status).toBe(200);
    const shortList = await call(shortApp, 'GET', '/api/admin/connections', {
      cookie: shortAdmin.cookie,
    });
    expect(shortList.status).toBe(503);
    const shortText = await shortList.text();
    expect(shortText).toContain('MCP credentials are not configured');
    expect(shortText).not.toContain(short);
    expect(shortText).not.toContain('MCP_CREDENTIAL_KEY');

    const shared = 'same-key-value-0123456789abcdef0';
    const sharedConfig = testConfig({ MCP_CREDENTIAL_KEY: shared, SHARE_LINK_KEY: shared });
    expect(sharedConfig.secrets.mcpCredentialKey).toBeNull();
    const sharedDeps = testDeps({ config: sharedConfig });
    const sharedApp = testApp(sharedDeps);
    const sharedAdmin = await signedIn(sharedDeps, 'admin');
    expect((await call(sharedApp, 'GET', '/api/public/meta')).status).toBe(200);
    const sharedList = await call(sharedApp, 'GET', '/api/admin/connections', {
      cookie: sharedAdmin.cookie,
    });
    expect(sharedList.status).toBe(503);
    const sharedText = await sharedList.text();
    expect(sharedText).not.toContain(shared);
    expect(sharedText).not.toContain('SHARE_LINK_KEY');

    const padded = ` \n${shared} `;
    const paddedConfig = testConfig({ MCP_CREDENTIAL_KEY: padded, SHARE_LINK_KEY: shared });
    expect(paddedConfig.secrets.mcpCredentialKey).toBeNull();
    const paddedDeps = testDeps({ config: paddedConfig });
    const paddedApp = testApp(paddedDeps);
    const paddedAdmin = await signedIn(paddedDeps, 'admin');
    expect((await call(paddedApp, 'GET', '/api/public/meta')).status).toBe(200);
    const paddedList = await call(paddedApp, 'GET', '/api/admin/connections', {
      cookie: paddedAdmin.cookie,
    });
    expect(paddedList.status).toBe(503);
    const paddedText = await paddedList.text();
    expect(paddedText).not.toContain(shared);
    expect(paddedText).not.toContain(padded.trim());
    expect(paddedText).not.toContain('SHARE_LINK_KEY');
    expect(paddedText).not.toContain('OTP_PEPPER');
  });
});

describe('missing MCP_CREDENTIAL_KEY', () => {
  it('answers MCP routes with 503 and leaves a non-MCP route working', async () => {
    const deps = testDeps();
    deps.config.secrets.mcpCredentialKey = null;
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const meta = await call(app, 'GET', '/api/public/meta');
    expect(meta.status).toBe(200);
    const list = await call(app, 'GET', '/api/admin/connections', { cookie: admin.cookie });
    expect(list.status).toBe(503);
    const text = await list.text();
    expect(text).toContain('MCP credentials are not configured');
    expect(text).not.toContain('MCP_CREDENTIAL_KEY');
    expect(text).not.toMatch(/[A-Za-z0-9+/]{32,}/);
  });
});

function connectionBody(responsibleUserId: string) {
  return {
    name: 'Example wiki',
    description: 'Synthetic wiki for tests',
    serverType: 'outline',
    serverUrl: 'https://wiki.example.com/mcp',
    authMethod: 'token',
    token: TOKEN,
    permission: 'read_only',
    clientFacingAllowed: false,
    dataSources: ['case_studies'],
    allowedUses: ['meeting_prep'],
    responsibleUserId,
    active: true,
  };
}
