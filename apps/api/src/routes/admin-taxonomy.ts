import {
  AppError,
  assertCan,
  CreateAllowedDomainBody,
  CreateCustomerBody,
  CreateIgnoredOrgBody,
  emailDomain,
  MAX_ALIASES,
  NewTaxonomyTermBody,
  normalizeOrg,
  PatchCustomerBody,
  PatchTaxonomyTermBody,
  slugify,
  TaxonomyKind,
  type Action,
} from '@vision/core';
import { adminVideos, catalog, detectionsRepo, isUniqueViolation } from '@vision/db';
import { Hono, type Context } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson } from '../validate.js';

/** Taxonomy, customers, the not-a-customer list and the allowed sign-in domains. */
export function adminTaxonomyRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock } = deps;

  const actor = (c: Context<AppEnv>, action: Action) => {
    const user = currentUser(c);
    assertCan(user, action);
    return user;
  };

  function kindOf(c: Context<AppEnv>) {
    const parsed = TaxonomyKind.safeParse(c.req.param('kind'));
    if (!parsed.success) throw new AppError('not_found', 'Unknown taxonomy kind');
    return parsed.data;
  }

  const slugOf = (name: string) => {
    const slug = slugify(name);
    if (slug === '') throw new AppError('validation', 'Name needs at least one letter or digit');
    return slug;
  };

  // ------------------------------------------------------------ taxonomy

  app.get('/api/admin/taxonomy/:kind', async (c) => {
    actor(c, 'video.read_unpublished');
    return c.json({ items: await catalog.listTerms(db, kindOf(c)) });
  });

  app.post('/api/admin/taxonomy/:kind', async (c) => {
    actor(c, 'taxonomy.write');
    const kind = kindOf(c);
    const body = await parseJson(c, NewTaxonomyTermBody);
    const at = clock.now();
    try {
      const term = await catalog.createTerm(
        db,
        {
          kind,
          name: body.name,
          slug: slugOf(body.name),
          at,
          ...(body.position === undefined ? {} : { position: body.position }),
        },
        (id) =>
          auditFor(deps, c, {
            action: 'taxonomy.create',
            targetType: 'taxonomy_term',
            targetId: id,
            metadata: { kind, name: body.name },
            at,
          }),
      );
      return c.json({ term }, 201);
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppError('conflict', 'A term with this name already exists');
      throw err;
    }
  });

  app.patch('/api/admin/taxonomy/:kind/:id', async (c) => {
    actor(c, 'taxonomy.write');
    const kind = kindOf(c);
    const term = await catalog.findTerm(db, kind, idParam(c, 'id'));
    if (!term) throw new AppError('not_found', 'Term not found');
    const body = await parseJson(c, PatchTaxonomyTermBody);
    const set = {
      ...(body.name === undefined ? {} : { name: body.name, slug: slugOf(body.name) }),
      ...(body.position === undefined ? {} : { position: body.position }),
      ...(body.active === undefined ? {} : { active: body.active }),
    };
    if (Object.keys(set).length === 0) throw new AppError('validation', 'Nothing to change');
    try {
      await catalog.updateTerm(
        db,
        term.id,
        set,
        auditFor(deps, c, {
          action: 'taxonomy.update',
          targetType: 'taxonomy_term',
          targetId: term.id,
          metadata: { kind, fields: Object.keys(set) },
        }),
      );
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppError('conflict', 'A term with this name already exists');
      throw err;
    }
    return c.json({ term: await catalog.findTerm(db, kind, term.id) });
  });

  /** Removes an unused term; one that videos still use is deactivated instead (they keep their label). */
  app.delete('/api/admin/taxonomy/:kind/:id', async (c) => {
    actor(c, 'taxonomy.write');
    const kind = kindOf(c);
    const term = await catalog.findTerm(db, kind, idParam(c, 'id'));
    if (!term) throw new AppError('not_found', 'Term not found');
    if (await catalog.termInUse(db, term.id)) {
      await catalog.updateTerm(
        db,
        term.id,
        { active: false },
        auditFor(deps, c, {
          action: 'taxonomy.deactivate',
          targetType: 'taxonomy_term',
          targetId: term.id,
          metadata: { kind },
        }),
      );
      return c.json({ id: term.id, deactivated: true });
    }
    await catalog.deleteTerm(
      db,
      term.id,
      auditFor(deps, c, {
        action: 'taxonomy.delete',
        targetType: 'taxonomy_term',
        targetId: term.id,
        metadata: { kind, name: term.name },
      }),
    );
    return c.json({ id: term.id, deactivated: false });
  });

  /**
   * A name or alias that did not exist before: published Anonymised videos whose stored text mentions it are
   * flagged for review (no AI is run). See `adminVideos.flagAnonymisedMentions`.
   */
  async function flagMentions(
    c: Context<AppEnv>,
    customer: { id: string; name: string; aliases: string[] },
    at: number,
  ) {
    await adminVideos.flagAnonymisedMentions(db, customer, at, (videoId) =>
      auditFor(deps, c, {
        action: 'video.customer_flag',
        targetType: 'video',
        targetId: videoId,
        metadata: { customerId: customer.id },
        at,
      }),
    );
  }

  // ------------------------------------------------------------ customers

  app.get('/api/admin/customers', async (c) => {
    actor(c, 'video.read_unpublished');
    const items = await catalog.listCustomers(db);
    return c.json({ items: items.map((i) => ({ ...i, videoCount: Number(i.videoCount) })) });
  });

  app.post('/api/admin/customers', async (c) => {
    const user = actor(c, 'taxonomy.write');
    const body = await parseJson(c, CreateCustomerBody);
    const aliases = body.aliases ?? [];
    const clash = await detectionsRepo.customerNamed(db, body.name);
    if (clash)
      throw new AppError('conflict', 'A customer with this name already exists', {
        customerId: clash.id,
      });
    const at = clock.now();
    const customer = await catalog.createCustomer(
      db,
      { name: body.name, aliases, by: user.id, at },
      (id) =>
        auditFor(deps, c, {
          action: 'customer.create',
          targetType: 'customer',
          targetId: id,
          metadata: { aliases: aliases.length },
          at,
        }),
    );
    await flagMentions(c, customer, at);
    return c.json({ customer }, 201);
  });

  app.patch('/api/admin/customers/:id', async (c) => {
    actor(c, 'taxonomy.write');
    const customer = await catalog.findCustomer(db, idParam(c, 'id'));
    if (!customer) throw new AppError('not_found', 'Customer not found');
    const body = await parseJson(c, PatchCustomerBody);
    if (body.name === undefined && body.aliases === undefined) {
      throw new AppError('validation', 'Nothing to change');
    }
    if (body.aliases && body.aliases.length > MAX_ALIASES) {
      throw new AppError('validation', `At most ${MAX_ALIASES} aliases`);
    }
    if (body.name !== undefined) {
      const clash = await detectionsRepo.customerNamed(db, body.name, customer.id);
      if (clash)
        throw new AppError('conflict', 'A customer with this name already exists', {
          customerId: clash.id,
        });
    }
    await catalog.updateCustomer(
      db,
      customer.id,
      {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.aliases === undefined ? {} : { aliases: body.aliases }),
      },
      auditFor(deps, c, {
        action: 'customer.update',
        targetType: 'customer',
        targetId: customer.id,
        metadata: {
          fields: [
            body.name === undefined ? null : 'name',
            body.aliases === undefined ? null : 'aliases',
          ].filter(Boolean),
        },
      }),
    );
    // Only names this customer did not answer to before can reveal a customer in an old video.
    const known = new Set([customer.name, ...customer.aliases].map(normalizeOrg));
    const added = [body.name, ...(body.aliases ?? [])].filter(
      (n): n is string => n !== undefined && !known.has(normalizeOrg(n)),
    );
    const [first, ...rest] = added;
    if (first !== undefined) {
      await flagMentions(c, { id: customer.id, name: first, aliases: rest }, clock.now());
    }
    return c.json({ customer: await catalog.findCustomer(db, customer.id) });
  });

  app.delete('/api/admin/customers/:id', async (c) => {
    actor(c, 'taxonomy.write');
    const customer = await catalog.findCustomer(db, idParam(c, 'id'));
    if (!customer) throw new AppError('not_found', 'Customer not found');
    if (await catalog.customerInUse(db, customer.id)) {
      throw new AppError(
        'conflict',
        'This customer is linked to videos or detections and cannot be deleted',
      );
    }
    await catalog.deleteCustomer(
      db,
      customer.id,
      auditFor(deps, c, {
        action: 'customer.delete',
        targetType: 'customer',
        targetId: customer.id,
        metadata: {},
      }),
    );
    return c.body(null, 204);
  });

  // ------------------------------------------------------------ not-a-customer list

  app.get('/api/admin/ignored-orgs', async (c) => {
    actor(c, 'video.read_unpublished');
    return c.json({ items: await catalog.listIgnored(db) });
  });

  app.post('/api/admin/ignored-orgs', async (c) => {
    const user = actor(c, 'taxonomy.write');
    const body = await parseJson(c, CreateIgnoredOrgBody);
    const normalized = normalizeOrg(body.name);
    if (normalized === '')
      throw new AppError('validation', 'Name needs at least one letter or digit');
    // Known customers always win over the ignore list, so an entry equal to one would only mislead.
    if (await detectionsRepo.customerNamed(db, body.name)) {
      throw new AppError('conflict', 'This organisation is a known customer and cannot be ignored');
    }
    const at = clock.now();
    try {
      const org = await catalog.createIgnored(
        db,
        { name: body.name, normalized, reason: body.reason ?? null, by: user.id, at },
        (id) =>
          auditFor(deps, c, {
            action: 'ignored_org.create',
            targetType: 'ignored_org',
            targetId: id,
            metadata: {},
            at,
          }),
      );
      return c.json({ ignoredOrg: org }, 201);
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppError('conflict', 'This organisation is already ignored');
      throw err;
    }
  });

  app.delete('/api/admin/ignored-orgs/:id', async (c) => {
    actor(c, 'taxonomy.write');
    const org = await catalog.findIgnored(db, idParam(c, 'id'));
    if (!org) throw new AppError('not_found', 'Not found');
    await catalog.deleteIgnored(
      db,
      org.id,
      auditFor(deps, c, {
        action: 'ignored_org.delete',
        targetType: 'ignored_org',
        targetId: org.id,
        metadata: {},
      }),
    );
    return c.body(null, 204);
  });

  // ------------------------------------------------------------ allowed sign-in domains

  app.get('/api/admin/allowed-domains', async (c) => {
    actor(c, 'user.manage');
    return c.json({ items: await catalog.listDomains(db) });
  });

  app.post('/api/admin/allowed-domains', async (c) => {
    const user = actor(c, 'user.manage');
    const { domain } = await parseJson(c, CreateAllowedDomainBody);
    try {
      await catalog.createDomain(
        db,
        { domain, by: user.id, at: clock.now() },
        auditFor(deps, c, {
          action: 'allowed_domain.create',
          targetType: 'allowed_domain',
          targetId: domain,
        }),
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('conflict', 'This domain is already allowed');
      throw err;
    }
    return c.json({ domain }, 201);
  });

  app.delete('/api/admin/allowed-domains/:domain', async (c) => {
    const user = actor(c, 'user.manage');
    const domain = (c.req.param('domain') ?? '').toLowerCase();
    if (domain === emailDomain(user.email)) {
      throw new AppError('conflict', 'You cannot remove your own sign-in domain');
    }
    if (!(await catalog.domainExists(db, domain)))
      throw new AppError('not_found', 'Domain not found');
    await catalog.deleteDomain(
      db,
      domain,
      auditFor(deps, c, {
        action: 'allowed_domain.delete',
        targetType: 'allowed_domain',
        targetId: domain,
      }),
    );
    return c.body(null, 204);
  });

  return app;
}
