import { env } from 'cloudflare:test';
import { afterAll, describe, expect, it } from 'vitest';
// Vite inlines the SQL. tsc has no loader for the query suffix.
// @ts-expect-error Vite ?raw import
import downSql from '../../../packages/db/down/0011_knowledge.sql?raw';
// @ts-expect-error Vite ?raw import
import upSql from '../../../packages/db/migrations/0011_knowledge.sql?raw';

const TABLES = [
  'knowledge_sources',
  'source_items',
  'item_versions',
  'knowledge_chunks',
  'knowledge_fts',
] as const;

function statements(sql: string): string[] {
  return sql
    .split(/--> statement-breakpoint/)
    .map((part) => part.trim())
    .filter((part) => part.replace(/--[^\n]*/g, '').trim() !== '');
}

const STUDIO_CHECK = `CREATE TABLE role_sections__studio (
	role_id text NOT NULL,
	section text NOT NULL,
	PRIMARY KEY (role_id, section),
	FOREIGN KEY (role_id) REFERENCES roles(id) ON UPDATE no action ON DELETE cascade,
	CHECK (section IN (
		'videos', 'shares', 'studio', 'bid', 'bid.qualify', 'bid.solution', 'bid.pricing',
		'bid.pricing.approve', 'bid.drafting', 'bid.reviews', 'bid.approve', 'winloss',
		'knowledge', 'access.admin', 'platform.admin'
	))
)`;

/** 0011 rebuilds role_sections without `studio`. Drop the grant first, and put the check back after. */
async function hideStudio(): Promise<void> {
  try {
    await env.DB.prepare(`DELETE FROM role_sections WHERE section = 'studio'`).run();
  } catch {
    // The table is missing only while a down migration has dropped it.
  }
}

async function restoreStudio(): Promise<void> {
  const row = await env.DB.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'role_sections'`,
  ).first<{ sql: string }>();
  if (!row?.sql || row.sql.includes("'studio'")) {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO role_sections (role_id, section)
       SELECT role_id, 'studio' FROM role_sections WHERE section = 'shares'`,
    ).run();
    return;
  }
  await env.DB.prepare(STUDIO_CHECK).run();
  await env.DB.prepare(
    `INSERT INTO role_sections__studio (role_id, section) SELECT role_id, section FROM role_sections`,
  ).run();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO role_sections__studio (role_id, section)
     SELECT role_id, 'studio' FROM role_sections WHERE section = 'shares'`,
  ).run();
  await env.DB.prepare(`DROP TABLE role_sections`).run();
  await env.DB.prepare(`ALTER TABLE role_sections__studio RENAME TO role_sections`).run();
}

async function apply(sql: string): Promise<void> {
  await hideStudio();
  for (const statement of statements(sql)) {
    try {
      await env.DB.prepare(statement).run();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`${statement.slice(0, 120)}\n${detail}`, { cause: err });
    }
  }
}

async function tableNames(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT name FROM sqlite_master WHERE name IN (${TABLES.map(() => '?').join(', ')}) ORDER BY name`,
  )
    .bind(...TABLES)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

describe('0011_knowledge', () => {
  afterAll(async () => {
    await apply(downSql);
    await apply(upSql);
    await restoreStudio();
    await env.DB.prepare(`DELETE FROM users WHERE id = '01KNOWLEDGEUSER0000000000'`).run();
  });

  it('runs up and down on a fresh database and on one with data', async () => {
    await apply(downSql);
    await apply(downSql);
    expect(await tableNames()).toEqual([]);

    await apply(upSql);
    expect(await tableNames()).toEqual([...TABLES].sort());

    await env.DB.prepare(
      `INSERT INTO users (id, email, role, created_at) VALUES ('01KNOWLEDGEUSER0000000000', 'knowledge-migration@example.com', 'admin', 1700000000000)`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO knowledge_sources (id, tenant_id, adapter, name, created_at, created_by)
       VALUES ('local:upload', 'local', 'upload', 'Upload', 1700000000000, '01KNOWLEDGEUSER0000000000')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO source_items (
         id, tenant_id, source_id, adapter, kind, label, confidentiality, region, client, sector, year,
         locator, title, web_url, author, source_modified_at, retrieved_at, retrieved_by, owner_user_id, content_sha256, rights,
         created_at, updated_at
       ) VALUES (
         'item1', 'local', 'local:upload', 'upload', 'proposal', 'sales_knowledge', 'internal', 'EU', NULL, NULL, 2026,
         '{"adapter":"upload","filename":"northwind.txt","mediaType":"text/plain","byteSize":24}',
         'Northwind proposal', NULL, NULL, NULL, 1700000000000, '01KNOWLEDGEUSER0000000000', '01KNOWLEDGEUSER0000000000',
         'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
         '{"status":"unreviewed","audience":null,"channels":[],"expiresAt":null,"reviewDueAt":null}',
         1700000000000, 1700000000000
       )`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO item_versions (id, tenant_id, item_id, content_sha256, byte_size, media_type, created_at, retrieved_at, retrieved_by)
       VALUES ('ver1', 'local', 'item1', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 24, 'text/plain', 1700000000000, 1700000000000, '01KNOWLEDGEUSER0000000000')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO knowledge_chunks (id, tenant_id, item_id, version_id, ordinal, heading, text, token_count)
       VALUES ('ver1:c0', 'local', 'item1', 'ver1', 0, 'Pricing', 'Northwind keeps the invoices in the EU.', 8)`,
    ).run();

    const hit = await env.DB.prepare(
      `SELECT count(*) AS n FROM knowledge_fts WHERE knowledge_fts MATCH 'northwind'`,
    ).first<{ n: number }>();
    expect(hit?.n).toBe(1);

    const tenant = await env.DB.prepare(
      `SELECT tenant_id FROM knowledge_sources UNION SELECT tenant_id FROM source_items
       UNION SELECT tenant_id FROM item_versions UNION SELECT tenant_id FROM knowledge_chunks`,
    ).all<{ tenant_id: string }>();
    expect(tenant.results.every((row) => row.tenant_id === 'local')).toBe(true);

    await apply(downSql);
    expect(await tableNames()).toEqual([]);
    const user = await env.DB.prepare(
      `SELECT count(*) AS n FROM users WHERE id = '01KNOWLEDGEUSER0000000000'`,
    ).first<{ n: number }>();
    expect(user?.n).toBe(1);

    await apply(upSql);
    expect(await tableNames()).toEqual([...TABLES].sort());
  });

  it('gives Admin the knowledge section after 0010 and takes it back on the way down', async () => {
    await apply(downSql);
    await apply(upSql);

    const admin = await env.DB.prepare(
      `SELECT section FROM role_sections WHERE role_id = 'role_admin' AND section = 'knowledge'`,
    ).first<{ section: string }>();
    expect(admin?.section).toBe('knowledge');
    const holders = await env.DB.prepare(
      `SELECT role_id FROM role_sections WHERE section = 'knowledge' ORDER BY role_id`,
    ).all<{ role_id: string }>();
    expect(holders.results.map((row) => row.role_id)).toEqual([
      'role_admin',
      'role_bid_contributor',
      'role_bid_manager',
      'role_director',
    ]);
    const retired = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM role_sections WHERE section IN ('knowledge.read', 'knowledge.admin')`,
    ).first<{ n: number }>();
    expect(retired?.n).toBe(0);
    expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);

    await apply(downSql);
    const gone = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM role_sections WHERE section = 'knowledge'`,
    ).first<{ n: number }>();
    expect(gone?.n).toBe(0);
    const restored = await env.DB.prepare(
      `SELECT role_id, section FROM role_sections
       WHERE section IN ('knowledge.read', 'knowledge.admin')
       ORDER BY role_id, section`,
    ).all<{ role_id: string; section: string }>();
    expect(restored.results).toEqual([
      { role_id: 'role_admin', section: 'knowledge.admin' },
      { role_id: 'role_admin', section: 'knowledge.read' },
      { role_id: 'role_bid_contributor', section: 'knowledge.read' },
      { role_id: 'role_bid_manager', section: 'knowledge.read' },
      { role_id: 'role_director', section: 'knowledge.read' },
    ]);
    await expect(
      env.DB.prepare(
        `INSERT INTO role_sections (role_id, section) VALUES ('role_admin', 'knowledge')`,
      ).run(),
    ).rejects.toThrow();
    const roles = await env.DB.prepare(`SELECT COUNT(*) AS n FROM roles`).first<{ n: number }>();
    expect(roles?.n).toBeGreaterThan(0);
    expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);

    await apply(upSql);
    expect(await tableNames()).toEqual([...TABLES].sort());
  });

  it('remaps every old knowledge grant, including a custom role, and restores those rows on the way down', async () => {
    await apply(downSql);
    await env.DB.prepare(
      `INSERT INTO roles (id, name, system, created_by, updated_by, created_at, updated_at)
       VALUES ('role_custom_knowledge', 'Custom knowledge', 0, NULL, NULL, 1, 1)`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO role_sections (role_id, section) VALUES ('role_custom_knowledge', 'knowledge.read')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO role_sections (role_id, section) VALUES ('role_custom_knowledge', 'knowledge.admin')`,
    ).run();

    try {
      await apply(upSql);
      const held = await env.DB.prepare(
        `SELECT role_id FROM role_sections WHERE section = 'knowledge' ORDER BY role_id`,
      ).all<{ role_id: string }>();
      expect(held.results.map((row) => row.role_id)).toEqual([
        'role_admin',
        'role_bid_contributor',
        'role_bid_manager',
        'role_custom_knowledge',
        'role_director',
      ]);
      const retired = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM role_sections WHERE section IN ('knowledge.read', 'knowledge.admin')`,
      ).first<{ n: number }>();
      expect(retired?.n).toBe(0);
      expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);

      await apply(downSql);
      const restored = await env.DB.prepare(
        `SELECT role_id, section FROM role_sections
         WHERE section IN ('knowledge.read', 'knowledge.admin')
         ORDER BY role_id, section`,
      ).all<{ role_id: string; section: string }>();
      expect(restored.results).toEqual([
        { role_id: 'role_admin', section: 'knowledge.admin' },
        { role_id: 'role_admin', section: 'knowledge.read' },
        { role_id: 'role_bid_contributor', section: 'knowledge.read' },
        { role_id: 'role_bid_manager', section: 'knowledge.read' },
        { role_id: 'role_custom_knowledge', section: 'knowledge.admin' },
        { role_id: 'role_custom_knowledge', section: 'knowledge.read' },
        { role_id: 'role_director', section: 'knowledge.read' },
      ]);
      const gone = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM role_sections WHERE section = 'knowledge'`,
      ).first<{ n: number }>();
      expect(gone?.n).toBe(0);
      expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
    } finally {
      await env.DB.prepare(
        `DELETE FROM role_sections WHERE role_id = 'role_custom_knowledge'`,
      ).run();
      await env.DB.prepare(`DELETE FROM roles WHERE id = 'role_custom_knowledge'`).run();
      await apply(upSql);
    }
  });

  it('allows one sha for two owners and rejects it for the same owner', async () => {
    const sha = 'b'.repeat(64);
    const insertUser = (id: string, email: string) =>
      env.DB.prepare(
        `INSERT INTO users (id, email, role, created_at) VALUES (?, ?, 'member', 1700000000000)`,
      )
        .bind(id, email)
        .run();
    const insertItem = (id: string, owner: string) =>
      env.DB.prepare(
        `INSERT INTO source_items (
           id, tenant_id, source_id, adapter, kind, label, confidentiality,
           locator, title, retrieved_at, retrieved_by, owner_user_id, content_sha256, rights,
           created_at, updated_at
         ) VALUES (
           ?, 'local', 'local:upload', 'upload', 'other', 'sales_knowledge', 'external',
           '{"adapter":"upload","filename":"note.png","mediaType":"image/png","byteSize":1}',
           'Note', 1700000000000, ?, ?, ?,
           '{"status":"unreviewed","audience":null,"channels":[],"expiresAt":null,"reviewDueAt":null}',
           1700000000000, 1700000000000
         )`,
      )
        .bind(id, owner, owner, sha)
        .run();
    await insertUser('owner-a-sha', 'owner-a-sha@example.com');
    await insertUser('owner-b-sha', 'owner-b-sha@example.com');
    await env.DB.prepare(
      `INSERT INTO knowledge_sources (id, tenant_id, adapter, name, created_at, created_by)
       VALUES ('local:upload', 'local', 'upload', 'Upload', 1700000000000, 'owner-a-sha')
       ON CONFLICT (id) DO NOTHING`,
    ).run();
    try {
      await insertItem('item-owner-a', 'owner-a-sha');
      await insertItem('item-owner-b', 'owner-b-sha');
      const rows = await env.DB.prepare(
        `SELECT count(*) AS n FROM source_items WHERE content_sha256 = ?`,
      )
        .bind(sha)
        .first<{ n: number }>();
      expect(rows?.n).toBe(2);
      await expect(insertItem('item-owner-a-again', 'owner-a-sha')).rejects.toThrow();
    } finally {
      await env.DB.prepare(
        `DELETE FROM source_items WHERE id IN ('item-owner-a', 'item-owner-b', 'item-owner-a-again')`,
      ).run();
    }
  });
});
