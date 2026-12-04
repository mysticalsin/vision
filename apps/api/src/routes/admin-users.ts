import {
  abortForErase,
  AppError,
  AuditListQuery,
  assertCan,
  hasSection,
  PageQuery,
  PatchUserBody,
  type AuditAction,
} from '@vision/core';
import { adminUsers, uploadAbortsRepo, users, access } from '@vision/db';
import { Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { cursorOf, idParam, parseCursor, parseJson, parseQuery } from '../validate.js';

/** Staff accounts (role, enable/disable) and the audit log. */
export function adminUserRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, storage } = deps;

  app.get('/api/admin/users', async (c) => {
    assertCan(currentUser(c), 'user.manage');
    const q = parseQuery(c, PageQuery);
    const cursor = parseCursor(q.cursor);
    const page = await adminUsers.listUsers(db, { limit: q.limit, ...(cursor ? { cursor } : {}) });
    const roles = await access.rolesForUsers(
      db,
      page.items.map((item) => item.id),
    );
    return c.json({
      items: page.items.map((item) => ({ ...item, roles: roles.get(item.id) ?? [] })),
      nextCursor: cursorOf(page.nextCursor),
    });
  });

  app.patch('/api/admin/users/:id', async (c) => {
    const me = currentUser(c);
    assertCan(me, 'user.manage');
    const target = await users.findById(db, idParam(c, 'id'));
    if (!target) throw new AppError('not_found', 'User not found');
    const body = await parseJson(c, PatchUserBody);
    if (body.disabled === true && target.id === me.id) {
      throw new AppError('conflict', 'You cannot disable your own account');
    }

    if (body.role !== undefined && !hasSection(me.sections, 'access.admin')) {
      throw new AppError('forbidden', 'You do not have access to do that.');
    }

    const at = clock.now();
    const audit = (action: AuditAction, metadata: Record<string, unknown>) =>
      auditFor(deps, c, { action, targetType: 'user', targetId: target.id, metadata, at });
    const audits = [
      ...(body.role !== undefined && body.role !== target.role
        ? [audit('user.role_change', { from: target.role, to: body.role })]
        : []),
      ...(body.disabled !== undefined && body.disabled !== (target.disabledAt !== null)
        ? [audit(body.disabled ? 'user.disable' : 'user.enable', {})]
        : []),
    ];

    const outcome = await adminUsers.changeUser(
      db,
      target,
      {
        ...(body.role === undefined ? {} : { role: body.role }),
        ...(body.disabled === undefined ? {} : { disabled: body.disabled }),
      },
      at,
      me.id,
      deps.config.secrets.bootstrapAdminEmail,
      audits,
      (shareId) =>
        auditFor(deps, c, {
          action: 'share.revoke',
          targetType: 'share',
          targetId: shareId,
          metadata: { reason: 'creator_disabled' },
          at,
        }),
    );
    if (outcome === 'last_admin' || outcome === 'protected') {
      throw new AppError('conflict', 'There must be at least one active admin');
    }
    if (outcome === 'forbidden') {
      throw new AppError('forbidden', 'You do not have access to do that.');
    }
    const updated = await users.findById(db, target.id);
    return c.json({
      user: updated && {
        id: updated.id,
        email: updated.email,
        name: updated.name,
        role: updated.role,
        disabledAt: updated.disabledAt,
      },
    });
  });

  app.post('/api/admin/users/:id/clear-personal-data', async (c) => {
    const me = currentUser(c);
    assertCan(me, 'user.manage');
    const target = await users.findById(db, idParam(c, 'id'));
    if (!target) throw new AppError('not_found', 'User not found');
    if (target.id === me.id) {
      throw new AppError('conflict', 'You cannot clear your own account');
    }
    const at = clock.now();
    const pending = await uploadAbortsRepo.listByOwner(db, target.id);
    await abortForErase(
      {
        storage,
        log: (event, data) => console.warn(event, JSON.stringify(data)),
      },
      pending,
    );
    await uploadAbortsRepo.forgetByOwner(db, target.id);
    await adminUsers.clearPersonalData(
      db,
      target,
      auditFor(deps, c, {
        action: 'user.clear_personal_data',
        targetType: 'user',
        targetId: target.id,
        metadata: {},
        at,
      }),
    );
    return c.json({ cleared: true });
  });

  app.get('/api/admin/audit', async (c) => {
    assertCan(currentUser(c), 'audit.read');
    const q = parseQuery(c, AuditListQuery);
    const cursor = parseCursor(q.cursor);
    const page = await adminUsers.listAudit(db, {
      limit: q.limit,
      action: q.action,
      prefix: q.prefix,
      actorId: q.actorId,
      from: q.from,
      to: q.to,
      targetType: q.targetType,
      targetId: q.targetId,
      ...(cursor ? { cursor } : {}),
    });
    return c.json({ items: page.items, nextCursor: cursorOf(page.nextCursor) });
  });

  return app;
}
