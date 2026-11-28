/**
 * A hidden delete and a missing id must look the same: status, body, audit, and logs.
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

const MISSING_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

beforeEach(clearKnowledge);

async function plantKnowledge(userId: string) {
  await env.DB.prepare(
    `INSERT INTO roles (id, name, system, created_at, updated_at)
     VALUES ('role_hidden_parity', 'Hidden parity', 0, 1, 1)
     ON CONFLICT (id) DO NOTHING`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO role_sections (role_id, section) VALUES ('role_hidden_parity', 'knowledge')
     ON CONFLICT (role_id, section) DO NOTHING`,
  ).run();
  await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(userId).run();
  await env.DB.prepare(
    `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, 'role_hidden_parity', 1)`,
  )
    .bind(userId)
    .run();
}

async function withConsole(
  run: () => Promise<Response> | Response,
): Promise<{ response: Response; logs: string[] }> {
  const logs: string[] = [];
  const original = {
    error: console.error,
    warn: console.warn,
    info: console.info,
    log: console.log,
  };
  const record =
    (name: 'error' | 'warn' | 'info' | 'log') =>
    (...args: unknown[]) => {
      logs.push(
        `${name}:${args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ')}`,
      );
      original[name](...args);
    };
  console.error = record('error');
  console.warn = record('warn');
  console.info = record('info');
  console.log = record('log');
  try {
    return { response: await run(), logs };
  } finally {
    console.error = original.error;
    console.warn = original.warn;
    console.info = original.info;
    console.log = original.log;
  }
}

async function deleteAndCompare(app: ReturnType<typeof testApp>, cookie: string, id: string) {
  const before = await count('SELECT COUNT(*) AS n FROM audit_log');
  const hidden = await withConsole(() =>
    call(app, 'DELETE', `/api/admin/knowledge/items/${id}`, { cookie }),
  );
  const afterHidden = await count('SELECT COUNT(*) AS n FROM audit_log');
  const missing = await withConsole(() =>
    call(app, 'DELETE', `/api/admin/knowledge/items/${MISSING_ID}`, { cookie }),
  );
  const afterMissing = await count('SELECT COUNT(*) AS n FROM audit_log');
  expect(hidden.response.status).toBe(missing.response.status);
  expect(hidden.response.status).toBe(404);
  expect(await hidden.response.json()).toEqual(await missing.response.json());
  expect(afterHidden).toBe(before);
  expect(afterMissing).toBe(afterHidden);
  expect(hidden.logs).toEqual([]);
  expect(missing.logs).toEqual([]);
}

describe('hidden delete parity', () => {
  it('hidden delete matches a missing id in status, body, audit, and logs', async () => {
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
        'hidden.png',
        {
          title: 'Hidden note',
          confidentiality: 'internal',
          ocrText: 'Hidden from the other holder',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    expect(saved.status).toBe(201);
    const id = ((await saved.json()) as { item: { id: string } }).item.id;
    await deleteAndCompare(app, other.cookie, id);
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(1);
  });

  it('delete of another tenant matches a missing id in status, body, audit, and logs', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    await plantKnowledge(owner.user.id);
    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(new TextEncoder().encode('Northwind note\n'), 'note.txt', {
        title: 'Other tenant',
        confidentiality: 'internal',
      }),
    });
    expect(saved.status).toBe(201);
    const id = ((await saved.json()) as { item: { id: string } }).item.id;
    await env.DB.prepare('UPDATE source_items SET tenant_id = ? WHERE id = ?')
      .bind('other-tenant', id)
      .run();
    await deleteAndCompare(app, owner.cookie, id);
    expect(await count(`SELECT COUNT(*) AS n FROM source_items WHERE id = '${id}'`)).toBe(1);
  });
});
