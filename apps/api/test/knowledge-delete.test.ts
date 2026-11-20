import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { signedIn } from './helpers.js';
import {
  call,
  clearKnowledge,
  count,
  knowledgeApp,
  knowledgeForm,
  PHRASE,
} from './knowledge-helpers.js';

/** A valid ULID that no test inserts. Invalid ids are a different 404 and are not this case. */
const UNKNOWN_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

beforeEach(clearKnowledge);

/** Knowledge section only. Not the seeded Admin role, so this caller is not an actual Admin. */
async function grantKnowledge(userId: string) {
  await env.DB.prepare(
    `INSERT INTO roles (id, name, system, created_at, updated_at)
     VALUES ('role_knowledge_delete', 'Knowledge delete', 0, 1, 1)
     ON CONFLICT (id) DO NOTHING`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO role_sections (role_id, section) VALUES ('role_knowledge_delete', 'knowledge')
     ON CONFLICT (role_id, section) DO NOTHING`,
  ).run();
  await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(userId).run();
  await env.DB.prepare(
    `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, 'role_knowledge_delete', 1)`,
  )
    .bind(userId)
    .run();
}

async function responseOf(res: Response) {
  const body = await res.text();
  const headers = [...res.headers.entries()]
    .map(([name, value]) => [name.toLowerCase(), value] as const)
    .sort((left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]));
  return { status: res.status, body, headers };
}

describe('knowledge delete', () => {
  it('removes the rows, the full-text entry and the stored objects', async () => {
    const { app, admin } = await knowledgeApp();
    const created = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(new TextEncoder().encode(`${PHRASE}\n`), 'northwind.txt', {
        title: 'Northwind proposal',
        kind: 'proposal',
        label: 'sales_knowledge',
      }),
    });
    expect(created.status).toBe(201);
    const { item } = (await created.json()) as { item: { id: string } };

    const before = await env.DB.prepare(
      `SELECT count(*) AS n FROM knowledge_fts WHERE knowledge_fts MATCH 'northwind'`,
    ).first<{ n: number }>();
    expect(before?.n).toBeGreaterThan(0);
    const stored = await env.BUCKET.list({ prefix: `knowledge/local/${item.id}/` });
    expect(stored.objects.length).toBe(2);

    const removed = await call(app, 'DELETE', `/api/admin/knowledge/items/${item.id}`, {
      cookie: admin.cookie,
    });
    expect(removed.status).toBe(204);

    expect(await count(`SELECT count(*) AS n FROM source_items WHERE id = '${item.id}'`)).toBe(0);
    expect(
      await count(`SELECT count(*) AS n FROM item_versions WHERE item_id = '${item.id}'`),
    ).toBe(0);
    expect(
      await count(`SELECT count(*) AS n FROM knowledge_chunks WHERE item_id = '${item.id}'`),
    ).toBe(0);
    const after = await env.DB.prepare(
      `SELECT count(*) AS n FROM knowledge_fts WHERE knowledge_fts MATCH 'northwind'`,
    ).first<{ n: number }>();
    expect(after?.n).toBe(0);
    const gone = await env.BUCKET.list({ prefix: `knowledge/local/${item.id}/` });
    expect(gone.objects).toEqual([]);
    expect(
      await count(`SELECT count(*) AS n FROM audit_log WHERE action = 'knowledge.delete'`),
    ).toBe(1);
  });

  it('answers another tenant, another owner and an unknown id with one response', async () => {
    const { app, deps } = await knowledgeApp();
    const owner = await signedIn(deps, 'member');
    const caller = await signedIn(deps, 'member');
    await grantKnowledge(owner.user.id);
    await grantKnowledge(caller.user.id);

    const upload = async (cookie: string, text: string, title: string, confidentiality: string) => {
      const created = await call(app, 'POST', '/api/admin/knowledge/items', {
        cookie,
        body: knowledgeForm(new TextEncoder().encode(text), `${title}.txt`, {
          title,
          kind: 'proposal',
          label: 'sales_knowledge',
          confidentiality,
        }),
      });
      expect(created.status).toBe(201);
      return ((await created.json()) as { item: { id: string } }).item.id;
    };

    // External: a read-scope filter would still return this row. Delete scope must not.
    const otherOwner = await upload(
      owner.cookie,
      'Harbour external note\n',
      'External note',
      'external',
    );
    // Owned by the caller, then placed in another tenant, so only the tenant predicate hides it.
    const otherTenant = await upload(
      caller.cookie,
      'Harbour tenant note\n',
      'Tenant note',
      'external',
    );
    await env.DB.prepare('UPDATE source_items SET tenant_id = ? WHERE id = ?')
      .bind('other-tenant', otherTenant)
      .run();
    expect(
      await count(
        `SELECT count(*) AS n FROM source_items WHERE id = '${otherTenant}' AND tenant_id = 'other-tenant'`,
      ),
    ).toBe(1);

    const remove = (id: string) =>
      call(app, 'DELETE', `/api/admin/knowledge/items/${id}`, { cookie: caller.cookie });
    const hiddenTenant = await responseOf(await remove(otherTenant));
    const hiddenOwner = await responseOf(await remove(otherOwner));
    const unknown = await responseOf(await remove(UNKNOWN_ID));

    expect(unknown.status).toBe(404);
    expect(JSON.parse(unknown.body)).toEqual({
      error: { code: 'not_found', message: 'Knowledge item not found' },
    });
    expect(hiddenTenant).toEqual(unknown);
    expect(hiddenOwner).toEqual(unknown);

    for (const id of [otherTenant, otherOwner]) {
      expect(await count(`SELECT count(*) AS n FROM source_items WHERE id = '${id}'`)).toBe(1);
      expect(await count(`SELECT count(*) AS n FROM item_versions WHERE item_id = '${id}'`)).toBe(
        1,
      );
      expect(
        await count(`SELECT count(*) AS n FROM knowledge_chunks WHERE item_id = '${id}'`),
      ).toBeGreaterThan(0);
      const stored = await env.BUCKET.list({ prefix: `knowledge/local/${id}/` });
      expect(stored.objects.length).toBe(2);
    }
    expect(
      await count(`SELECT count(*) AS n FROM audit_log WHERE action = 'knowledge.delete'`),
    ).toBe(0);
  });
});
