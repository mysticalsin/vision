import {
  AppError,
  CreateRoleBody,
  DeleteRoleBody,
  DecisionsQuery,
  PutMappingBody,
  RecomputeBody,
  ResolveReviewBody,
  SetUserRolesBody,
  UpdateRoleBody,
  newId,
} from '@vision/core';
import { access, isUniqueViolation, recordAudit, schema } from '@vision/db';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { ensureScope, recomputeAll } from '../access-scope.js';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson, parseQuery } from '../validate.js';

function roleIdParam(c: { req: { param: (name: string) => string | undefined } }): string {
  const value = c.req.param('id') ?? '';
  if (!/^(?:role_[a-z0-9_]+|[0-9A-HJKMNP-TV-Z]{26})$/.test(value)) {
    throw new AppError('not_found', 'Not found');
  }
  return value;
}

/** Access administration: region mapping, reviews, decisions, and roles. */
export function adminAccessRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock } = deps;

  app.get('/api/admin/access/mapping', async (c) => c.json(await access.latestMapping(db)));

  app.put('/api/admin/access/mapping', async (c) => {
    const body = await parseJson(c, PutMappingBody);
    const saved = await access.saveMapping(db, body.directorGroup, body.entries);
    await recordAudit(
      db,
      auditFor(deps, c, {
        action: 'access.mapping_update',
        targetType: 'access_mapping',
        targetId: String(saved.version),
        metadata: { what: `mapping ${saved.version}`, why: body.reason, version: saved.version },
      }),
    );
    return c.json(saved);
  });

  app.get('/api/admin/access/reviews', async (c) => {
    return c.json({ items: await access.listReviews(db, 'open') });
  });

  app.post('/api/admin/access/reviews/:id/resolve', async (c) => {
    const body = await parseJson(c, ResolveReviewBody);
    const id = idParam(c, 'id');
    const outcome = await access.resolveReview(db, {
      id,
      actorId: currentUser(c).id,
      reason: body.reason,
      exceptionRegions: body.exceptionRegions ?? null,
      exceptionDays: body.exceptionDays ?? null,
      at: clock.now(),
    });
    if (outcome === 'missing') throw new AppError('not_found', 'Review not found');
    if (outcome === 'closed') throw new AppError('conflict', 'Review is already resolved');
    await recordAudit(
      db,
      auditFor(deps, c, {
        action: 'access.review_resolve',
        targetType: 'scope_review',
        targetId: id,
        metadata: {
          what: 'resolve review',
          why: body.reason,
          exceptionRegions: body.exceptionRegions ?? null,
          exceptionDays: body.exceptionDays ?? null,
        },
      }),
    );
    return c.json({ id });
  });

  app.get('/api/admin/access/decisions', async (c) => {
    const q = parseQuery(c, DecisionsQuery);
    return c.json({ items: await access.listDecisions(db, q.userId) });
  });

  app.post('/api/admin/access/recompute', async (c) => {
    const body = await parseJson(c, RecomputeBody);
    if (body.userId) await ensureScope(deps, body.userId);
    else await recomputeAll(deps);
    await recordAudit(
      db,
      auditFor(deps, c, {
        action: 'access.recompute',
        targetType: 'user',
        targetId: body.userId ?? 'all',
        metadata: { what: body.userId ?? 'all', why: body.reason },
      }),
    );
    return c.json({ ok: true });
  });

  app.get('/api/admin/access/roles', async (c) => c.json({ items: await access.listRoles(db) }));

  app.post('/api/admin/access/roles', async (c) => {
    const body = await parseJson(c, CreateRoleBody);
    const at = clock.now();
    const id = newId(at);
    const me = currentUser(c);
    const outcome = await access.createRole(db, {
      id,
      name: body.name,
      actorId: me.id,
      at,
      sections: body.sections ?? [],
      bootstrapEmail: deps.config.secrets.bootstrapAdminEmail,
    });
    if (outcome === 'conflict')
      throw new AppError('conflict', 'A role with that name already exists');
    if (outcome === 'forbidden')
      throw new AppError('forbidden', 'You do not have access to do that.');
    await recordAudit(
      db,
      auditFor(deps, c, {
        action: 'role.create',
        targetType: 'role',
        targetId: id,
        metadata: { what: body.name, why: body.reason, sections: body.sections ?? [] },
        at,
      }),
    );
    return c.json({ role: await access.findRole(db, id) }, 201);
  });

  app.put('/api/admin/access/roles/:id', async (c) => {
    const id = roleIdParam(c);
    const body = await parseJson(c, UpdateRoleBody);
    const existing = await access.findRole(db, id);
    if (!existing) throw new AppError('not_found', 'Role not found');
    const me = currentUser(c);
    const at = clock.now();
    if (body.name !== undefined && body.name !== existing.name) {
      try {
        const renamed = await access.renameRole(db, id, body.name, me.id, at);
        if (renamed === 'locked') throw new AppError('conflict', 'Admin cannot be renamed');
        if (renamed === 'missing') throw new AppError('not_found', 'Role not found');
        if (renamed === 'conflict') {
          throw new AppError('conflict', 'A role with that name already exists');
        }
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new AppError('conflict', 'A role with that name already exists');
        }
        throw err;
      }
      await recordAudit(
        db,
        auditFor(deps, c, {
          action: 'role.rename',
          targetType: 'role',
          targetId: id,
          metadata: { what: body.name, from: existing.name, why: body.reason },
          at,
        }),
      );
    }
    if (body.sections !== undefined) {
      const outcome = await access.setRoleSections(
        db,
        id,
        body.sections,
        me.id,
        at,
        deps.config.secrets.bootstrapAdminEmail,
        auditFor(deps, c, {
          action: 'role.sections_update',
          targetType: 'role',
          targetId: id,
          metadata: { what: body.sections, why: body.reason },
          at,
        }),
      );
      if (outcome === 'missing') throw new AppError('not_found', 'Role not found');
      if (outcome === 'locked') throw new AppError('conflict', 'Admin keeps every section');
      if (outcome === 'forbidden')
        throw new AppError('forbidden', 'You do not have access to do that.');
    }
    return c.json({ role: await access.findRole(db, id) });
  });

  app.delete('/api/admin/access/roles/:id', async (c) => {
    const id = roleIdParam(c);
    const body = await parseJson(c, DeleteRoleBody);
    const outcome = await access.deleteRole(
      db,
      id,
      currentUser(c).id,
      deps.config.secrets.bootstrapAdminEmail,
    );
    if (outcome === 'missing') throw new AppError('not_found', 'Role not found');
    if (outcome === 'system') throw new AppError('conflict', 'A seeded role cannot be deleted');
    if (outcome === 'forbidden')
      throw new AppError('forbidden', 'You do not have access to do that.');
    await recordAudit(
      db,
      auditFor(deps, c, {
        action: 'role.delete',
        targetType: 'role',
        targetId: id,
        metadata: { what: id, why: body.reason },
      }),
    );
    return c.json({ id });
  });

  app.put('/api/admin/access/users/:id/roles', async (c) => {
    const userId = idParam(c, 'id');
    const body = await parseJson(c, SetUserRolesBody);
    const me = currentUser(c);
    const at = clock.now();
    const outcome = await access.setUserRoles(db, {
      userId,
      roleIds: body.roleIds,
      ...(body.jobTitle === undefined
        ? {}
        : { jobTitle: body.jobTitle === '' ? null : body.jobTitle }),
      grantedBy: me.id,
      at,
      bootstrapEmail: deps.config.secrets.bootstrapAdminEmail,
      audit: auditFor(deps, c, {
        action: 'user.roles_change',
        targetType: 'user',
        targetId: userId,
        metadata: { what: body.roleIds, why: body.reason },
        at,
      }),
    });
    if (outcome === 'missing') throw new AppError('not_found', 'User not found');
    if (outcome === 'unknown_role') throw new AppError('validation', 'Unknown role');
    if (outcome === 'forbidden')
      throw new AppError('forbidden', 'You do not have access to do that.');
    if (outcome === 'last_admin') {
      throw new AppError('conflict', 'There must be at least one active admin');
    }
    const stored = await access.roleIdsForUser(db, userId);
    const [row] = await db
      .select({ jobTitle: schema.users.jobTitle })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    return c.json({ userId, roleIds: stored, jobTitle: row?.jobTitle ?? null });
  });

  return app;
}
