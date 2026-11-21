import { env } from 'cloudflare:test';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error Vite ?raw import
import downSql from '../../../packages/db/down/0016_bids.sql?raw';
// @ts-expect-error Vite ?raw import
import upSql from '../../../packages/db/migrations/0016_bids.sql?raw';

const TABLES = ['bids', 'bid_fields', 'bid_shares'] as const;

function statements(sql: string): string[] {
  return sql
    .split(/--> statement-breakpoint/)
    .map((part) => part.trim())
    .filter((part) => part.replace(/--[^\n]*/g, '').trim() !== '');
}

async function apply(sql: string): Promise<void> {
  for (const statement of statements(sql)) {
    await env.DB.prepare(statement).run();
  }
}

async function names(sql: string): Promise<string[]> {
  const { results } = await env.DB.prepare(sql).all<{ name: string }>();
  return results.map((row) => row.name);
}

describe('0016_bids', () => {
  afterAll(async () => {
    await apply(downSql);
    await apply(upSql);
  });

  it('creates only the bid tables and leaves facts, roles and search in place', async () => {
    const body = upSql.replace(/--[^\n]*/g, '');
    expect(body).not.toMatch(/0012|0013|0014|0015/);
    const sectionsBefore = await env.DB.prepare('SELECT count(*) AS n FROM role_sections').first<{
      n: number;
    }>();
    expect(await names(`SELECT name FROM sqlite_master WHERE name = 'knowledge_fts'`)).toEqual([
      'knowledge_fts',
    ]);
    expect(await names(`SELECT name FROM sqlite_master WHERE name = 'company_facts'`)).toEqual([
      'company_facts',
    ]);

    await apply(downSql);
    await apply(downSql);
    expect(
      await names(
        `SELECT name FROM sqlite_master WHERE name IN ('bids', 'bid_fields', 'bid_shares')`,
      ),
    ).toEqual([]);

    await apply(upSql);
    expect(
      await names(
        `SELECT name FROM sqlite_master WHERE name IN ('bids', 'bid_fields', 'bid_shares') ORDER BY name`,
      ),
    ).toEqual([...TABLES].sort());

    await apply(downSql);
    expect(await names(`SELECT name FROM sqlite_master WHERE name = 'company_facts'`)).toEqual([
      'company_facts',
    ]);
    expect(await names(`SELECT name FROM sqlite_master WHERE name = 'knowledge_fts'`)).toEqual([
      'knowledge_fts',
    ]);
    const sectionsAfter = await env.DB.prepare('SELECT count(*) AS n FROM role_sections').first<{
      n: number;
    }>();
    expect(sectionsAfter?.n).toBe(sectionsBefore?.n);
    await apply(upSql);
  });

  it('does not leave send confirmations orphaned when 0017 is applied', async () => {
    await env.DB.prepare(
      `INSERT INTO users (id, email, role, created_at) VALUES ('01BIDDOWNUSER000000000000', 'bid-down@example.com', 'admin', 1)`,
    ).run();
    const userId = '01BIDDOWNUSER000000000000';
    await env.DB.prepare(
      `INSERT INTO bids (id, tenant_id, title, company, template_id, template_version, rfp_text, context, created_by, created_at, updated_at)
       VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FAV', 'local', 'TEST down', 'mantu', 'proposal-v1', 1, '', '', ?, 1, 1)`,
    )
      .bind(userId)
      .run();
    await env.DB.prepare(
      `CREATE TABLE bid_send_confirmations (
         id text PRIMARY KEY NOT NULL,
         bid_id text NOT NULL,
         user_id text NOT NULL,
         document_hash text NOT NULL,
         recipients_hash text NOT NULL,
         expires_at integer NOT NULL,
         FOREIGN KEY (bid_id) REFERENCES bids(id) ON DELETE cascade,
         FOREIGN KEY (user_id) REFERENCES users(id)
       )`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO bid_send_confirmations (id, bid_id, user_id, document_hash, recipients_hash, expires_at)
       VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FB1', '01ARZ3NDEKTSV4RRFFQ69G5FAV', ?, 'abc', 'def', 1)`,
    )
      .bind(userId)
      .run();
    await apply(downSql);
    expect(
      await names(
        `SELECT name FROM sqlite_master WHERE name IN ('bids', 'bid_fields', 'bid_shares', 'bid_send_confirmations') ORDER BY name`,
      ),
    ).toEqual([]);
    await apply(upSql);
  });
});
