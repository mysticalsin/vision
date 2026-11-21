import {
  AppError,
  canActForSection,
  hasSection,
  isOverdue,
  newId,
  parseFactDraft,
  parseFactPatch,
  assertValueInSource,
  type FactDraft,
} from '@vision/core';
import { facts, type FactRow } from '@vision/db';
import type { Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam } from '../validate.js';

function present(row: FactRow, now: number) {
  return {
    id: row.id,
    company: row.company,
    kind: row.kind,
    subject: row.subject,
    value: row.value,
    source: row.source,
    ownerSection: row.ownerSection,
    verifiedAt: row.verifiedAt,
    reviewDueAt: row.reviewDueAt,
    overdue: isOverdue(row.reviewDueAt, now),
    updatedAt: row.updatedAt,
  };
}

function scopeOf(sections: readonly string[]) {
  return { admin: hasSection(sections, 'platform.admin'), sections };
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new AppError('validation', 'Request body must be valid JSON');
  }
}

async function loadManaged(deps: AppDeps, id: string, sections: readonly string[]) {
  const row = await facts.findFact(deps.db, id);
  if (!row || !canActForSection(sections, row.ownerSection)) {
    throw new AppError('not_found', 'Not found');
  }
  return row;
}

/** Company facts. The caller already holds `bid`. Owner checks happen here. */
export function mountFactRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  app.get('/api/bids/facts/overdue', async (c) => {
    const user = currentUser(c);
    const rows = await facts.listOverdue(deps.db, scopeOf(user.sections), deps.clock.now());
    return c.json({ facts: rows.map((row) => present(row, deps.clock.now())) });
  });

  app.get('/api/bids/facts', async (c) => {
    const user = currentUser(c);
    const rows = await facts.listFacts(deps.db, scopeOf(user.sections));
    return c.json({ facts: rows.map((row) => present(row, deps.clock.now())) });
  });

  app.post('/api/bids/facts', async (c) => {
    const user = currentUser(c);
    const draft: FactDraft = parseFactDraft(await readJson(c));
    if (!canActForSection(user.sections, draft.ownerSection)) {
      throw new AppError('forbidden', 'Forbidden');
    }
    const at = deps.clock.now();
    const id = newId(at);
    const outcome = await facts.insertFact(
      deps.db,
      id,
      draft,
      user.id,
      at,
      auditFor(deps, c, {
        action: 'fact.create',
        targetType: 'company_fact',
        targetId: id,
        metadata: { company: draft.company, kind: draft.kind, ownerSection: draft.ownerSection },
        at,
      }),
    );
    if (outcome === 'exists') throw new AppError('conflict', 'That fact already exists');
    const row = await facts.findFact(deps.db, id);
    if (!row) throw new AppError('not_found', 'Not found');
    return c.json({ fact: present(row, at) }, 201);
  });

  app.get('/api/bids/facts/:id', async (c) => {
    const user = currentUser(c);
    const row = await loadManaged(deps, idParam(c, 'id'), user.sections);
    const revisions = await facts.revisionsFor(deps.db, row.id);
    return c.json({ fact: present(row, deps.clock.now()), revisions });
  });

  app.patch('/api/bids/facts/:id', async (c) => {
    const user = currentUser(c);
    const existing = await loadManaged(deps, idParam(c, 'id'), user.sections);
    const patch = parseFactPatch(await readJson(c));
    const next = {
      value: patch.value ?? existing.value,
      source: patch.source ?? existing.source,
      reviewDueAt: patch.reviewDueAt ?? existing.reviewDueAt,
    };
    assertValueInSource(next.value, next.source);
    const at = deps.clock.now();
    await facts.updateFact(
      deps.db,
      existing,
      next,
      user.id,
      at,
      auditFor(deps, c, {
        action: 'fact.update',
        targetType: 'company_fact',
        targetId: existing.id,
        metadata: {
          company: existing.company,
          kind: existing.kind,
          ownerSection: existing.ownerSection,
        },
        at,
      }),
    );
    const row = await facts.findFact(deps.db, existing.id);
    if (!row) throw new AppError('not_found', 'Not found');
    return c.json({ fact: present(row, at) });
  });

  app.delete('/api/bids/facts/:id', async (c) => {
    const user = currentUser(c);
    const existing = await loadManaged(deps, idParam(c, 'id'), user.sections);
    const at = deps.clock.now();
    await facts.deleteFact(
      deps.db,
      existing,
      auditFor(deps, c, {
        action: 'fact.deleted',
        targetType: 'company_fact',
        targetId: existing.id,
        metadata: { tenantId: existing.tenantId },
        at,
      }),
    );
    return c.body(null, 204);
  });

  app.post('/api/bids/facts/:id/verify', async (c) => {
    const user = currentUser(c);
    const existing = await loadManaged(deps, idParam(c, 'id'), user.sections);
    const at = deps.clock.now();
    await facts.verifyFact(
      deps.db,
      existing,
      user.id,
      at,
      auditFor(deps, c, {
        action: 'fact.verify',
        targetType: 'company_fact',
        targetId: existing.id,
        metadata: {
          company: existing.company,
          kind: existing.kind,
          ownerSection: existing.ownerSection,
        },
        at,
      }),
    );
    const row = await facts.findFact(deps.db, existing.id);
    if (!row) throw new AppError('not_found', 'Not found');
    return c.json({ fact: present(row, at) });
  });
}
