import { env } from 'cloudflare:test';
import { knowledgeTextKey, newId } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { signedIn, testApp, testDeps } from './helpers.js';
import { call, clearKnowledge, count, knowledgeApp, knowledgeForm } from './knowledge-helpers.js';

/** 1×1 PNG. Trailing bytes keep two uploads from sharing one content hash. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  ),
  (char) => char.charCodeAt(0),
);

/** OCR text the server will store. Longer than this is refused. */
const OCR_TEXT_MAX_CHARS = 100_000;

beforeEach(clearKnowledge);

async function grantKnowledge(userId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO roles (id, name, system, created_at, updated_at)
     VALUES ('role_knowledge_disclosure', 'Knowledge disclosure', 0, 1, 1)
     ON CONFLICT (id) DO NOTHING`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO role_sections (role_id, section)
     VALUES ('role_knowledge_disclosure', 'knowledge')
     ON CONFLICT (role_id, section) DO NOTHING`,
  ).run();
  await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(userId).run();
  await env.DB.prepare(
    `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, 'role_knowledge_disclosure', 1)`,
  )
    .bind(userId)
    .run();
}

function png(mark: number): Uint8Array {
  const copy = new Uint8Array(PNG.length + 1);
  copy.set(PNG);
  copy[PNG.length] = mark;
  return copy;
}

describe('knowledge delete does not reveal a hidden id', () => {
  it('returns the same 404 body for an unknown id, another tenant, and an item the caller may not delete', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'member');
    const other = await signedIn(deps, 'member');
    await grantKnowledge(owner.user.id);
    await grantKnowledge(other.user.id);

    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        new TextEncoder().encode('Northwind keeps the regional proposal\n'),
        'note.txt',
        { confidentiality: 'internal' },
      ),
    });
    expect(saved.status).toBe(201);
    const id = ((await saved.json()) as { item: { id: string } }).item.id;
    const before = await env.BUCKET.list({ prefix: `knowledge/local/${id}/` });
    expect(before.objects.length).toBeGreaterThan(0);

    const unknown = await call(app, 'DELETE', `/api/admin/knowledge/items/${newId()}`, {
      cookie: other.cookie,
    });
    expect(unknown.status).toBe(404);
    const unknownBody = await unknown.text();

    await env.DB.prepare('UPDATE source_items SET tenant_id = ? WHERE id = ?')
      .bind('other-tenant', id)
      .run();
    const otherTenant = await call(app, 'DELETE', `/api/admin/knowledge/items/${id}`, {
      cookie: other.cookie,
    });
    expect(otherTenant.status).toBe(404);
    expect(await otherTenant.text()).toBe(unknownBody);
    expect(await count(`SELECT count(*) AS n FROM source_items WHERE id = '${id}'`)).toBe(1);

    await env.DB.prepare('UPDATE source_items SET tenant_id = ? WHERE id = ?')
      .bind('local', id)
      .run();
    const hidden = await call(app, 'DELETE', `/api/admin/knowledge/items/${id}`, {
      cookie: other.cookie,
    });
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).toBe(unknownBody);
    expect(await count('SELECT count(*) AS n FROM source_items')).toBe(1);
    const after = await env.BUCKET.list({ prefix: `knowledge/local/${id}/` });
    expect(after.objects.map((object) => object.key).sort()).toEqual(
      before.objects.map((object) => object.key).sort(),
    );
  });
});

describe('knowledge OCR fields are user-supplied', () => {
  it('stores confidence as a fraction in [0, 1] and marks the reading as user-supplied', async () => {
    const { app, admin } = await knowledgeApp();
    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        png(1),
        'scan.png',
        {
          title: 'Scan',
          confidentiality: 'internal',
          ocrText: 'Northwind keeps the regional proposal',
          ocrConfidence: '80',
          ocrPages: JSON.stringify([{ page: 1, confidence: 80 }]),
        },
        'image/png',
      ),
    });
    expect(saved.status).toBe(201);
    const body = (await saved.json()) as {
      item: {
        provenance: {
          locator: {
            ocr?: { source?: string; confidence: number; pages: { confidence: number }[] };
          };
        };
      };
    };
    expect(body.item.provenance.locator.ocr?.source).toBe('user');
    expect(body.item.provenance.locator.ocr?.confidence).toBeCloseTo(0.8);
    expect(body.item.provenance.locator.ocr?.pages[0]?.confidence).toBeCloseTo(0.8);
  });

  it('clamps confidence into [0, 1] and does not let that number change a server flag', async () => {
    const { app, admin } = await knowledgeApp();
    const flags: boolean[] = [];
    for (const [mark, score] of [
      [2, '0'],
      [3, '100'],
      [4, '-4'],
      [5, '250'],
    ] as const) {
      const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
        cookie: admin.cookie,
        body: knowledgeForm(
          png(mark),
          `scan-${mark}.png`,
          {
            title: `Scan ${mark}`,
            confidentiality: 'internal',
            ocrText: `Northwind keeps the regional proposal ${mark}`,
            ocrConfidence: score,
            ocrPages: JSON.stringify([{ page: 1, confidence: Number(score) }]),
          },
          'image/png',
        ),
      });
      expect(saved.status, score).toBe(201);
      const ocr = (
        (await saved.json()) as {
          item: {
            provenance: { locator: { ocr?: { confidence: number; low: boolean } } };
          };
        }
      ).item.provenance.locator.ocr;
      expect(ocr?.confidence).toBeGreaterThanOrEqual(0);
      expect(ocr?.confidence).toBeLessThanOrEqual(1);
      flags.push(ocr?.low === true);
    }
    expect(new Set(flags).size).toBe(1);
  });

  it('stores an OCR reading at the character cap and refuses one character more', async () => {
    const { app, admin } = await knowledgeApp();
    const atCap = 'N'.repeat(OCR_TEXT_MAX_CHARS);
    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        png(6),
        'cap.png',
        {
          title: 'Cap',
          confidentiality: 'internal',
          ocrText: atCap,
          ocrConfidence: '80',
          ocrPages: JSON.stringify([{ page: 1, confidence: 80 }]),
        },
        'image/png',
      ),
    });
    expect(saved.status).toBe(201);
    const id = ((await saved.json()) as { item: { id: string } }).item.id;
    const stored = await env.BUCKET.get(knowledgeTextKey(id));
    expect(await stored?.text()).toBe(atCap);

    const over = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        png(7),
        'over.png',
        {
          title: 'Over',
          confidentiality: 'internal',
          ocrText: `${atCap}x`,
          ocrConfidence: '80',
          ocrPages: JSON.stringify([{ page: 1, confidence: 80 }]),
        },
        'image/png',
      ),
    });
    expect(over.status).toBe(400);
    expect(await count('SELECT count(*) AS n FROM source_items')).toBe(1);
  });
});
