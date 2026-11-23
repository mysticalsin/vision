import {
  AllowlistBody,
  AppError,
  assertCan,
  capToolNames,
  checkAllowlistOrigin,
  checkServerUrl,
  connectionAttribution,
  CreateConnectionBody,
  PatchConnectionBody,
  ReplaceCredentialBody,
  newId,
  transitionConnection,
  validateConnectionChoices,
  type ConnectionEvent,
  type McpProbeResult,
} from '@vision/core';
import { connections, isUniqueViolation, users } from '@vision/db';
import { openCredential, sealCredential } from '@vision/cf/seal';
import { Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson } from '../validate.js';

/** Admin MCP connections. The token is accepted on create and credential replace and is never returned. */
export function adminConnectionRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, config } = deps;

  function credentialKey(): string {
    const key = config.secrets.mcpCredentialKey;
    if (key === null) throw new AppError('unavailable', 'MCP credentials are not configured');
    return key;
  }

  function actor(c: Parameters<typeof currentUser>[0]) {
    credentialKey();
    const user = currentUser(c);
    assertCan(user, 'settings.write');
    return user;
  }

  async function requireAdminUser(id: string) {
    const user = await users.findById(db, id);
    if (!user || user.role !== 'admin' || user.disabledAt !== null) {
      throw new AppError('validation', 'The responsible person must be an active administrator');
    }
    return user;
  }

  async function origins() {
    return connections.allowlistOrigins(db);
  }

  app.get('/api/admin/connections/allowlist', async (c) => {
    actor(c);
    return c.json({ items: await connections.listAllowlist(db) });
  });

  app.post('/api/admin/connections/allowlist', async (c) => {
    const user = actor(c);
    const body = await parseJson(c, AllowlistBody);
    const checked = checkAllowlistOrigin(body.origin);
    if (!checked.ok) throw new AppError('validation', checked.message);
    const at = clock.now();
    try {
      await connections.addAllowlist(
        db,
        { origin: checked.origin, actorId: user.id, at },
        auditFor(deps, c, {
          action: 'connection.allowlist_add',
          targetType: 'mcp_allowlist',
          targetId: checked.origin,
          metadata: { origin: checked.origin },
          at,
        }),
      );
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppError('conflict', 'That origin is already on the allowlist');
      throw err;
    }
    return c.json({ origin: checked.origin, createdAt: at }, 201);
  });

  app.delete('/api/admin/connections/allowlist/*', async (c) => {
    const user = actor(c);
    const raw = c.req.path.slice('/api/admin/connections/allowlist/'.length);
    let origin: string;
    try {
      origin = decodeURIComponent(raw);
    } catch {
      throw new AppError('validation', 'That origin is not valid');
    }
    const checked = checkAllowlistOrigin(origin);
    if (!checked.ok) throw new AppError('validation', checked.message);
    const at = clock.now();
    const listed = (await connections.listAllowlist(db)).some(
      (row) => row.origin === checked.origin,
    );
    const onOrigin = (row: { serverUrl: string }) => {
      try {
        return new URL(row.serverUrl).origin === checked.origin;
      } catch {
        return false;
      }
    };
    let affected = (await connections.listConnections(db)).filter(onOrigin);
    const settled = (status: string) => status === 'disabled' || status === 'connection_error';
    if (!listed && affected.length === 0) {
      throw new AppError('not_found', 'That origin is not on the allowlist');
    }
    if (!listed && affected.every((row) => settled(row.status))) {
      return c.body(null, 204);
    }
    if (affected.length > 0) await deps.beforeConnectionWrite?.();
    affected = (await connections.listConnections(db)).filter(onOrigin);
    const audits = [
      ...(listed
        ? [
            auditFor(deps, c, {
              action: 'connection.allowlist_remove' as const,
              targetType: 'mcp_allowlist',
              targetId: checked.origin,
              metadata: { origin: checked.origin },
              at,
            }),
          ]
        : []),
      ...affected.map((row) => {
        const next = transitionConnection(row.status, { type: 'origin_disallowed' });
        return auditFor(deps, c, {
          action: 'connection.origin_disallowed' as const,
          targetType: 'mcp_connection',
          targetId: row.id,
          metadata: {
            statusBefore: row.status,
            statusAfter: next.ok ? next.state : row.status,
            serverUrl: row.serverUrl,
          },
          at,
        });
      }),
    ];
    await connections.disallowAllowlistOrigin(
      db,
      { origin: checked.origin, at, actorId: user.id },
      audits,
    );
    return c.body(null, 204);
  });

  app.get('/api/admin/connections', async (c) => {
    actor(c);
    return c.json({ items: await connections.listConnections(db) });
  });

  app.post('/api/admin/connections', async (c) => {
    const user = actor(c);
    const body = await parseJson(c, CreateConnectionBody);
    const choices = validateConnectionChoices(body);
    if (!choices.ok) throw new AppError('validation', choices.message);
    const url = checkServerUrl(body.serverUrl, await origins());
    if (!url.ok) throw new AppError('validation', url.message);
    await requireAdminUser(body.responsibleUserId);
    const created = transitionConnection(null, { type: 'create', active: body.active });
    if (!created.ok) throw new AppError('validation', created.reason);
    const at = clock.now();
    const id = newId(at);
    const ciphertext = await sealCredential(credentialKey(), id, body.token);
    let saved;
    try {
      saved = await connections.insertConnection(
        db,
        {
          id,
          name: body.name,
          description: body.description,
          serverType: body.serverType,
          serverUrl: url.url,
          status: created.state,
          dataSources: [...body.dataSources],
          allowedUses: [...body.allowedUses],
          responsibleUserId: body.responsibleUserId,
          credentialCiphertext: ciphertext,
          actorId: user.id,
          at,
        },
        auditFor(deps, c, {
          action: 'connection.create',
          targetType: 'mcp_connection',
          targetId: id,
          metadata: {
            statusAfter: created.state,
            dataSources: body.dataSources,
            permission: 'read_only',
          },
          at,
        }),
      );
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppError('conflict', 'A connection with that name already exists');
      throw err;
    }
    return c.json(saved, 201);
  });

  app.patch('/api/admin/connections/:id', async (c) => {
    const user = actor(c);
    const id = idParam(c, 'id');
    const current = await connections.findConnectionRecord(db, id);
    if (!current) throw new AppError('not_found', 'Connection not found');
    const body = await parseJson(c, PatchConnectionBody);
    const next = {
      permission: body.permission ?? current.permission,
      clientFacingAllowed: body.clientFacingAllowed ?? current.clientFacingAllowed,
      dataSources: body.dataSources ?? current.dataSources,
      allowedUses: body.allowedUses ?? current.allowedUses,
    };
    const choices = validateConnectionChoices(next);
    if (!choices.ok) throw new AppError('validation', choices.message);
    let serverUrl = current.serverUrl;
    if (body.serverUrl !== undefined) {
      const url = checkServerUrl(body.serverUrl, await origins());
      if (!url.ok) throw new AppError('validation', url.message);
      serverUrl = url.url;
    }
    if (body.responsibleUserId !== undefined) await requireAdminUser(body.responsibleUserId);
    const at = clock.now();
    const urlChanged = body.serverUrl !== undefined && serverUrl !== current.serverUrl;
    const moved = urlChanged
      ? transitionConnection(current.status, { type: 'server_url_changed' })
      : null;
    if (moved && !moved.ok) throw new AppError('conflict', moved.reason);
    const statusAfter = moved?.ok ? moved.state : current.status;
    if (urlChanged) await deps.beforeConnectionWrite?.();
    const wrote = await connections.updateConnection(
      db,
      id,
      {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.description === undefined ? {} : { description: body.description }),
        ...(body.serverType === undefined ? {} : { serverType: body.serverType }),
        ...(body.serverUrl === undefined ? {} : { serverUrl }),
        ...(body.dataSources === undefined ? {} : { dataSources: [...body.dataSources] }),
        ...(body.allowedUses === undefined ? {} : { allowedUses: [...body.allowedUses] }),
        ...(body.responsibleUserId === undefined
          ? {}
          : { responsibleUserId: body.responsibleUserId }),
        ...(urlChanged ? { status: statusAfter, tools: [] } : {}),
        updatedAt: at,
        updatedBy: user.id,
      },
      auditFor(deps, c, {
        action: 'connection.update',
        targetType: 'mcp_connection',
        targetId: id,
        metadata: {
          statusBefore: current.status,
          statusAfter,
          ...(urlChanged ? { serverUrlBefore: current.serverUrl, serverUrlAfter: serverUrl } : {}),
          dataSources: next.dataSources,
          permission: 'read_only',
        },
        at,
      }),
      urlChanged ? current.status : undefined,
    );
    if (urlChanged && !wrote) {
      throw new AppError('conflict', 'The connection changed while it was being updated');
    }
    const saved = await connections.findConnection(db, id);
    if (!saved) throw new AppError('not_found', 'Connection not found');
    return c.json(saved);
  });

  app.put('/api/admin/connections/:id/credential', async (c) => {
    const user = actor(c);
    const id = idParam(c, 'id');
    const current = await connections.findConnectionRecord(db, id);
    if (!current) throw new AppError('not_found', 'Connection not found');
    const body = await parseJson(c, ReplaceCredentialBody);
    const moved = transitionConnection(current.status, { type: 'replace_credential' });
    if (!moved.ok) throw new AppError('conflict', moved.reason);
    const at = clock.now();
    const ciphertext = await sealCredential(credentialKey(), id, body.token);
    await deps.beforeConnectionWrite?.();
    const wrote = await connections.replaceCredential(
      db,
      id,
      {
        ciphertext,
        status: moved.state,
        at,
        actorId: user.id,
        expectedStatus: current.status,
      },
      auditFor(deps, c, {
        action: 'connection.credential_replace',
        targetType: 'mcp_connection',
        targetId: id,
        metadata: {
          statusBefore: current.status,
          statusAfter: moved.state,
          permission: 'read_only',
        },
        at,
      }),
    );
    if (!wrote) {
      throw new AppError('conflict', 'The connection changed while it was being updated');
    }
    const saved = await connections.findConnection(db, id);
    if (!saved) throw new AppError('not_found', 'Connection not found');
    return c.json(saved);
  });

  async function move(
    c: Parameters<typeof currentUser>[0],
    id: string,
    type: 'enable' | 'disable',
  ) {
    const user = actor(c);
    const current = await connections.findConnectionRecord(db, id);
    if (!current) throw new AppError('not_found', 'Connection not found');
    const moved = transitionConnection(current.status, { type });
    if (!moved.ok) throw new AppError('conflict', moved.reason);
    const at = clock.now();
    await connections.setConnectionStatus(
      db,
      id,
      { status: moved.state, at, actorId: user.id },
      auditFor(deps, c, {
        action: type === 'enable' ? 'connection.enable' : 'connection.disable',
        targetType: 'mcp_connection',
        targetId: id,
        metadata: {
          statusBefore: current.status,
          statusAfter: moved.state,
          dataSources: current.dataSources,
          permission: 'read_only',
        },
        at,
      }),
    );
    const saved = await connections.findConnection(db, id);
    if (!saved) throw new AppError('not_found', 'Connection not found');
    void user;
    return c.json(saved);
  }

  app.delete('/api/admin/connections/:id', async (c) => {
    actor(c);
    const id = idParam(c, 'id');
    const removed = await connections.deleteConnection(
      db,
      id,
      auditFor(deps, c, {
        action: 'connection.delete',
        targetType: 'mcp_connection',
        targetId: id,
        at: clock.now(),
      }),
    );
    if (!removed) throw new AppError('not_found', 'That connection does not exist');
    return c.body(null, 204);
  });

  app.post('/api/admin/connections/:id/enable', (c) => move(c, idParam(c, 'id'), 'enable'));
  app.post('/api/admin/connections/:id/disable', (c) => move(c, idParam(c, 'id'), 'disable'));

  app.post('/api/admin/connections/:id/test', async (c) => {
    const user = actor(c);
    const id = idParam(c, 'id');
    const current = await connections.findConnectionRecord(db, id);
    if (!current) throw new AppError('not_found', 'Connection not found');
    const allowed = transitionConnection(current.status, { type: 'test_failed' });
    if (!allowed.ok) throw new AppError('conflict', allowed.reason);
    const at = clock.now();
    const url = checkServerUrl(current.serverUrl, await origins());
    let result: McpProbeResult;
    if (!url.ok) {
      result = { outcome: 'failed', errorClass: 'off_allowlist', elapsedMs: 0 };
    } else if (!current.credentialCiphertext) {
      result = { outcome: 'unauthenticated', errorClass: 'unauthenticated', elapsedMs: 0 };
    } else {
      let token: string;
      try {
        token = await openCredential(credentialKey(), current.id, current.credentialCiphertext);
      } catch {
        throw new AppError('validation', 'The stored credential could not be opened');
      }
      result = await deps.mcp.probe({ serverUrl: url.url, token, allowlist: await origins() });
      if (result.outcome === 'success') {
        result = { ...result, tools: capToolNames(result.tools, token) };
      }
    }
    const event: ConnectionEvent =
      result.outcome === 'success'
        ? { type: 'test_succeeded' }
        : result.outcome === 'unauthenticated'
          ? { type: 'test_unauthenticated' }
          : { type: 'test_failed' };
    const moved = transitionConnection(current.status, event);
    if (!moved.ok) throw new AppError('conflict', moved.reason);
    const errorClass = result.outcome === 'success' ? null : result.errorClass;
    const attribution = connectionAttribution({
      connectionName: current.name,
      serverType: current.serverType,
      retrievedAt: at,
      title: null,
      sourceDate: null,
      sourceUrl: null,
    });
    const wrote = await connections.recordTestOutcome(
      db,
      id,
      {
        status: current.status,
        credentialSetAt: current.credential.set ? current.credential.setAt : null,
        serverUrl: current.serverUrl,
      },
      {
        status: moved.state,
        at,
        actorId: user.id,
        lastRequestAt: at,
        ...(result.outcome === 'success'
          ? { lastSuccessAt: at, tools: result.tools, lastErrorClass: null }
          : { lastErrorClass: errorClass }),
      },
      auditFor(deps, c, {
        action: 'connection.test',
        targetType: 'mcp_connection',
        targetId: id,
        metadata: {
          statusBefore: current.status,
          statusAfter: moved.state,
          outcome: result.outcome,
          elapsedMs: result.elapsedMs,
          toolCount: result.outcome === 'success' ? result.tools.length : 0,
          permission: 'read_only',
        },
        at,
      }),
    );
    if (!wrote) {
      throw new AppError('conflict', 'The connection changed while the test was running');
    }
    const savedTools = result.outcome === 'success' ? result.tools : [];
    const resultId = await connections.addTestResult(db, {
      connectionId: id,
      actorId: user.id,
      startedAt: at,
      elapsedMs: result.elapsedMs,
      outcome: result.outcome,
      toolNames: savedTools,
      attribution,
      errorClass,
    });
    const saved = await connections.findConnection(db, id);
    if (!saved) throw new AppError('not_found', 'Connection not found');
    return c.json({
      connection: saved,
      result: {
        id: resultId,
        startedAt: at,
        elapsedMs: result.elapsedMs,
        outcome: result.outcome,
        call: 'tools/list',
        dataSources: saved.dataSources,
        toolCount: savedTools.length,
        toolNames: savedTools,
        permissionIssue: errorClass === 'permission',
        authIssue: result.outcome === 'unauthenticated',
        errorClass,
        attribution,
      },
    });
  });

  return app;
}
