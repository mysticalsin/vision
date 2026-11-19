/**
 * Worker runtime. A knowledge holder sees another person's item only when it is
 * not the most restrictive confidentiality. Delete stays with the owner and an Admin.
 */
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { signedIn, testApp, testDeps } from './helpers.js';
import { call, clearKnowledge, count, knowledgeForm } from './knowledge-helpers.js';

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  ),
  (char) => char.charCodeAt(0),
);

const JPEG = Uint8Array.from(
  atob(
    '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAIAAgDASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLAFF/f//Z',
  ),
  (char) => char.charCodeAt(0),
);

beforeEach(clearKnowledge);

async function plantKnowledge(userId: string) {
  await env.DB.prepare(
    `INSERT INTO roles (id, name, system, created_at, updated_at)
     VALUES ('role_knowledge_scope', 'Knowledge scope', 0, 1, 1)
     ON CONFLICT (id) DO NOTHING`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO role_sections (role_id, section) VALUES ('role_knowledge_scope', 'knowledge')
     ON CONFLICT (role_id, section) DO NOTHING`,
  ).run();
  await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(userId).run();
  await env.DB.prepare(
    `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, 'role_knowledge_scope', 1)`,
  )
    .bind(userId)
    .run();
}

describe('knowledge item scope', () => {
  it('hides a restrictive item from another holder, and delete stays with the owner or an Admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    const admin = await signedIn(deps, 'admin');
    await plantKnowledge(owner.user.id);
    await plantKnowledge(other.user.id);

    const internal = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        PNG,
        'internal.png',
        {
          title: 'Internal note',
          confidentiality: 'internal',
          ocrText: 'Harbour internal note',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    expect(internal.status).toBe(201);
    const internalId = ((await internal.json()) as { item: { id: string; ownerId: string } }).item;
    expect(internalId.ownerId).toBe(owner.user.id);

    const external = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        JPEG,
        'external.jpg',
        {
          title: 'External note',
          confidentiality: 'external',
          ocrText: 'Harbour external note',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/jpeg',
      ),
    });
    expect(external.status).toBe(201);
    const externalId = ((await external.json()) as { item: { id: string } }).item.id;

    const listed = (await (
      await call(app, 'GET', '/api/admin/knowledge/items', { cookie: other.cookie })
    ).json()) as { items: { id: string }[] };
    expect(listed.items.map((item) => item.id)).toEqual([externalId]);
    expect(listed.items.map((item) => item.id)).not.toContain(internalId.id);

    const found = await call(app, 'GET', `/api/admin/knowledge/items/${internalId.id}`, {
      cookie: other.cookie,
    });
    expect(found.status).toBe(404);
    const seen = await call(app, 'GET', `/api/admin/knowledge/items/${externalId}`, {
      cookie: other.cookie,
    });
    expect(seen.status).toBe(200);

    const search = (await (
      await call(app, 'GET', '/api/admin/knowledge/search?q=Harbour', { cookie: other.cookie })
    ).json()) as { hits: { item: { id: string }; snippet: string }[] };
    expect(search.hits.map((hit) => hit.item.id)).toEqual([externalId]);
    expect(search.hits.some((hit) => hit.snippet.includes('internal'))).toBe(false);

    const deniedInternal = await call(
      app,
      'DELETE',
      `/api/admin/knowledge/items/${internalId.id}`,
      {
        cookie: other.cookie,
      },
    );
    expect(deniedInternal.status).toBe(403);
    const deniedExternal = await call(app, 'DELETE', `/api/admin/knowledge/items/${externalId}`, {
      cookie: other.cookie,
    });
    expect(deniedExternal.status).toBe(403);
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(2);

    const ownerList = (await (
      await call(app, 'GET', '/api/admin/knowledge/items', { cookie: owner.cookie })
    ).json()) as { items: { id: string }[] };
    expect(ownerList.items.map((item) => item.id)).toContain(internalId.id);
    const ownerSearch = (await (
      await call(app, 'GET', '/api/admin/knowledge/search?q=internal', { cookie: owner.cookie })
    ).json()) as { hits: { item: { id: string } }[] };
    expect(ownerSearch.hits.map((hit) => hit.item.id)).toContain(internalId.id);

    const ownerSees = await call(app, 'GET', `/api/admin/knowledge/items/${internalId.id}`, {
      cookie: owner.cookie,
    });
    expect(ownerSees.status).toBe(200);
    const adminSees = await call(app, 'GET', `/api/admin/knowledge/items/${internalId.id}`, {
      cookie: admin.cookie,
    });
    expect(adminSees.status).toBe(200);

    const ownerDeletes = await call(app, 'DELETE', `/api/admin/knowledge/items/${externalId}`, {
      cookie: owner.cookie,
    });
    expect(ownerDeletes.status).toBe(204);
    const adminDeletes = await call(app, 'DELETE', `/api/admin/knowledge/items/${internalId.id}`, {
      cookie: admin.cookie,
    });
    expect(adminDeletes.status).toBe(204);
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(0);
  });

  it('does not reveal or overwrite a hidden item when the same bytes are uploaded', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    const admin = await signedIn(deps, 'admin');
    await plantKnowledge(owner.user.id);
    await plantKnowledge(other.user.id);

    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        PNG,
        'secret.png',
        {
          title: 'Internal note',
          confidentiality: 'internal',
          ocrText: 'Harbour internal note',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    expect(saved.status).toBe(201);
    const hidden = ((await saved.json()) as { item: { id: string; ownerId: string } }).item;

    const stolen = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: other.cookie,
      body: knowledgeForm(
        PNG,
        'secret.png',
        {
          title: 'Stolen title',
          confidentiality: 'external',
          ocrText: 'Stolen text',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    const stolenBody = (await stolen.json()) as {
      created?: boolean;
      item?: { id: string; ownerId: string; title: string };
    };
    const leaked = JSON.stringify(stolenBody);
    expect(leaked).not.toContain(hidden.id);
    expect(leaked).not.toContain(hidden.ownerId);
    expect(leaked).not.toContain('Internal note');
    expect(stolenBody.item?.id).not.toBe(hidden.id);
    const preview = (
      (await (
        await call(app, 'GET', `/api/admin/knowledge/items/${hidden.id}`, { cookie: owner.cookie })
      ).json()) as { preview: string }
    ).preview;
    expect(preview).toContain('Harbour internal note');
    expect(preview).not.toContain('Stolen');

    const ownerAgain = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        PNG,
        'secret.png',
        {
          title: 'Internal note',
          confidentiality: 'internal',
          ocrText: 'Harbour internal note corrected',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
          ocrCorrected: '1',
        },
        'image/png',
      ),
    });
    expect(ownerAgain.status).toBe(200);
    const ownerBody = (await ownerAgain.json()) as { created: boolean; item: { id: string } };
    expect(ownerBody.created).toBe(false);
    expect(ownerBody.item.id).toBe(hidden.id);

    const adminAgain = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        PNG,
        'secret.png',
        {
          title: 'Internal note',
          confidentiality: 'internal',
          ocrText: 'Harbour internal note corrected',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    expect(adminAgain.status).toBe(200);
    const adminBody = (await adminAgain.json()) as { item: { id: string } };
    expect(adminBody.item.id).toBe(hidden.id);
  });

  it('does not treat platform admin on a custom role as an actual Admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const custom = await signedIn(deps, 'member');
    await plantKnowledge(owner.user.id);
    await env.DB.prepare(
      `INSERT INTO roles (id, name, system, created_at, updated_at)
       VALUES ('role_platform_knowledge', 'Platform knowledge', 0, 1, 1)`,
    ).run();
    for (const section of ['platform.admin', 'knowledge']) {
      await env.DB.prepare(
        `INSERT INTO role_sections (role_id, section) VALUES ('role_platform_knowledge', ?)`,
      )
        .bind(section)
        .run();
    }
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(custom.user.id).run();
    await env.DB.prepare(
      `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, 'role_platform_knowledge', 1)`,
    )
      .bind(custom.user.id)
      .run();

    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        JPEG,
        'hidden.jpg',
        {
          title: 'Owner only',
          confidentiality: 'internal',
          ocrText: 'Owner only note',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/jpeg',
      ),
    });
    expect(saved.status).toBe(201);
    const id = ((await saved.json()) as { item: { id: string } }).item.id;
    expect(
      (await call(app, 'GET', `/api/admin/knowledge/items/${id}`, { cookie: custom.cookie }))
        .status,
    ).toBe(404);
    const listed = (await (
      await call(app, 'GET', '/api/admin/knowledge/items', { cookie: custom.cookie })
    ).json()) as { items: { id: string }[] };
    expect(listed.items.map((item) => item.id)).not.toContain(id);
    expect(
      (await call(app, 'DELETE', `/api/admin/knowledge/items/${id}`, { cookie: custom.cookie }))
        .status,
    ).toBe(403);
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(1);
  });

  function outline(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(outline);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, outline((value as Record<string, unknown>)[key])]),
      );
    }
    return typeof value;
  }

  it('answers a hidden duplicate with the same shape as a new file', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    await plantKnowledge(owner.user.id);
    await plantKnowledge(other.user.id);
    const hidden = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        PNG,
        'secret.png',
        {
          title: 'Internal note',
          confidentiality: 'internal',
          ocrText: 'Harbour internal note',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    expect(hidden.status).toBe(201);
    const hiddenId = ((await hidden.json()) as { item: { id: string } }).item.id;

    const fresh = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: other.cookie,
      body: knowledgeForm(
        JPEG,
        'fresh.jpg',
        {
          title: 'Fresh note',
          confidentiality: 'external',
          ocrText: 'Fresh bytes',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/jpeg',
      ),
    });
    const copy = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: other.cookie,
      body: knowledgeForm(
        PNG,
        'mine.png',
        {
          title: 'My note',
          confidentiality: 'external',
          ocrText: 'My copy',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    expect(copy.status).toBe(fresh.status);
    expect(copy.status).toBe(201);
    const freshBody = (await fresh.json()) as {
      created: boolean;
      item: { id: string; ownerId: string };
    };
    const copyBody = (await copy.json()) as {
      created: boolean;
      item: { id: string; ownerId: string };
    };
    expect(copyBody.created).toBe(true);
    expect(copyBody.item.ownerId).toBe(other.user.id);
    expect(copyBody.item.id).not.toBe(hiddenId);
    expect(outline(copyBody)).toEqual(outline(freshBody));
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(3);
  });

  it('does not replace a visible item for someone who does not own it', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    await plantKnowledge(owner.user.id);
    await plantKnowledge(other.user.id);
    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        JPEG,
        'shared.jpg',
        {
          title: 'Shared note',
          confidentiality: 'external',
          ocrText: 'Original visible',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/jpeg',
      ),
    });
    const id = ((await saved.json()) as { item: { id: string } }).item.id;
    const again = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: other.cookie,
      body: knowledgeForm(
        JPEG,
        'shared.jpg',
        {
          title: 'Hijack',
          confidentiality: 'external',
          ocrText: 'Hijacked text',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
          ocrCorrected: '1',
        },
        'image/jpeg',
      ),
    });
    expect(again.status).toBe(200);
    const body = (await again.json()) as { created: boolean; item: { id: string } };
    expect(body.created).toBe(false);
    expect(body.item.id).toBe(id);
    const preview = (
      (await (
        await call(app, 'GET', `/api/admin/knowledge/items/${id}`, { cookie: owner.cookie })
      ).json()) as { preview: string }
    ).preview;
    expect(preview).toContain('Original visible');
    expect(preview).not.toContain('Hijacked');
    expect(
      await count(`SELECT count(*) AS n FROM audit_log WHERE action = 'knowledge.update'`),
    ).toBe(0);
  });

  it('lets an actual Admin replace the text and records the update', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const admin = await signedIn(deps, 'admin');
    await plantKnowledge(owner.user.id);
    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        JPEG,
        'shared.jpg',
        {
          title: 'Shared note',
          confidentiality: 'internal',
          ocrText: 'Original visible',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/jpeg',
      ),
    });
    const id = ((await saved.json()) as { item: { id: string } }).item.id;
    const again = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        JPEG,
        'shared.jpg',
        {
          title: 'Shared note',
          confidentiality: 'internal',
          ocrText: 'Admin corrected',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
          ocrCorrected: '1',
        },
        'image/jpeg',
      ),
    });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { item: { id: string } }).item.id).toBe(id);
    const preview = (
      (await (
        await call(app, 'GET', `/api/admin/knowledge/items/${id}`, { cookie: admin.cookie })
      ).json()) as { preview: string }
    ).preview;
    expect(preview).toContain('Admin corrected');
    expect(
      await count(`SELECT count(*) AS n FROM audit_log WHERE action = 'knowledge.update'`),
    ).toBe(1);
  });

  it('returns the caller’s own copy when a visible copy of the same bytes also exists', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    await plantKnowledge(owner.user.id);
    await plantKnowledge(other.user.id);
    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        PNG,
        'secret.png',
        {
          title: 'Internal note',
          confidentiality: 'internal',
          ocrText: 'Owner original',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    const ownerId = ((await saved.json()) as { item: { id: string } }).item.id;
    const mine = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: other.cookie,
      body: knowledgeForm(
        PNG,
        'mine.png',
        {
          title: 'My note',
          confidentiality: 'external',
          ocrText: 'My copy',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    expect(mine.status).toBe(201);
    const mineId = ((await mine.json()) as { item: { id: string } }).item.id;
    await env.DB.prepare(`UPDATE source_items SET confidentiality = 'external' WHERE id = ?`)
      .bind(ownerId)
      .run();
    const again = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: other.cookie,
      body: knowledgeForm(
        PNG,
        'mine.png',
        {
          title: 'My note',
          confidentiality: 'external',
          ocrText: 'My copy revised',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
          ocrCorrected: '1',
        },
        'image/png',
      ),
    });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { item: { id: string } }).item.id).toBe(mineId);
    const ownerPreview = (
      (await (
        await call(app, 'GET', `/api/admin/knowledge/items/${ownerId}`, { cookie: owner.cookie })
      ).json()) as { preview: string }
    ).preview;
    const minePreview = (
      (await (
        await call(app, 'GET', `/api/admin/knowledge/items/${mineId}`, { cookie: other.cookie })
      ).json()) as { preview: string }
    ).preview;
    expect(ownerPreview).toContain('Owner original');
    expect(minePreview).toContain('My copy revised');
  });
});

describe('confidential knowledge', () => {
  it('hides a confidential item from a holder who is not the owner or an Admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    const admin = await signedIn(deps, 'admin');
    await plantKnowledge(owner.user.id);
    await plantKnowledge(other.user.id);

    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(new TextEncoder().encode('Harbour confidential note'), 'note.txt', {
        title: 'Confidential note',
        confidentiality: 'confidential',
      }),
    });
    expect(saved.status).toBe(201);
    const id = ((await saved.json()) as { item: { id: string; confidentiality: string } }).item;
    expect(id.confidentiality).toBe('confidential');

    const listed = (await (
      await call(app, 'GET', '/api/admin/knowledge/items', { cookie: other.cookie })
    ).json()) as { items: { id: string }[] };
    expect(listed.items.map((item) => item.id)).not.toContain(id.id);
    expect(
      (await call(app, 'GET', `/api/admin/knowledge/items/${id.id}`, { cookie: other.cookie }))
        .status,
    ).toBe(404);
    const search = (await (
      await call(app, 'GET', '/api/admin/knowledge/search?q=Harbour', { cookie: other.cookie })
    ).json()) as { hits: { item: { id: string } }[] };
    expect(search.hits.map((hit) => hit.item.id)).not.toContain(id.id);
    expect(
      (await call(app, 'GET', `/api/admin/knowledge/items/${id.id}`, { cookie: owner.cookie }))
        .status,
    ).toBe(200);
    expect(
      (await call(app, 'GET', `/api/admin/knowledge/items/${id.id}`, { cookie: admin.cookie }))
        .status,
    ).toBe(200);
  });

  it('saves confidentiality from the item', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    await plantKnowledge(owner.user.id);
    await plantKnowledge(other.user.id);

    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(new TextEncoder().encode('Harbour shared note'), 'shared.txt', {
        title: 'Shared note',
        confidentiality: 'external',
      }),
    });
    expect(saved.status).toBe(201);
    const id = ((await saved.json()) as { item: { id: string } }).item.id;
    const edited = await call(app, 'PATCH', `/api/admin/knowledge/items/${id}`, {
      cookie: owner.cookie,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confidentiality: 'confidential' }),
    });
    expect(edited.status).toBe(200);
    expect(
      ((await edited.json()) as { item: { confidentiality: string } }).item.confidentiality,
    ).toBe('confidential');
    expect(
      (await call(app, 'GET', `/api/admin/knowledge/items/${id}`, { cookie: other.cookie })).status,
    ).toBe(404);
  });
});
