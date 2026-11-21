import { env } from 'cloudflare:test';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error Vite ?raw import
import downSql from '../../../packages/db/down/0015_company_facts.sql?raw';
// @ts-expect-error Vite ?raw import
import upSql from '../../../packages/db/migrations/0015_company_facts.sql?raw';

const TABLES = ['company_facts', 'company_fact_revisions'] as const;

function statements(sql: string): string[] {
  return sql
    .split(/--> statement-breakpoint/)
    .map((part) => part.trim())
    .filter((part) => part.replace(/--[^\n]*/g, '').trim() !== '');
}

async function apply(sql: string): Promise<void> {
  for (const statement of statements(sql)) {
    try {
      await env.DB.prepare(statement).run();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`${statement.slice(0, 120)}\n${detail}`, { cause: err });
    }
  }
}

async function names(sql: string, bind: string[] = []): Promise<string[]> {
  const { results } = await env.DB.prepare(sql)
    .bind(...bind)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

describe('0015_company_facts', () => {
  afterAll(async () => {
    await apply(downSql);
    await apply(upSql);
    await env.DB.prepare(`DELETE FROM users WHERE id = '01FACTSUSER00000000000000'`).run();
  });

  it('creates only its tables, rejects a value outside the source, and leaves the rest on the way down', async () => {
    const body = upSql.replace(/--[^\n]*/g, '');
    expect(body).not.toMatch(/0012|0013|0014/);
    expect(await names(`SELECT name FROM sqlite_master WHERE name = 'knowledge_fts'`)).toEqual([
      'knowledge_fts',
    ]);
    const sectionsBefore = await env.DB.prepare(`SELECT count(*) AS n FROM role_sections`).first<{
      n: number;
    }>();

    await apply(downSql);
    await apply(downSql);
    expect(
      await names(
        `SELECT name FROM sqlite_master WHERE name IN ('company_facts', 'company_fact_revisions')`,
      ),
    ).toEqual([]);

    await apply(upSql);
    expect(
      await names(
        `SELECT name FROM sqlite_master WHERE name IN (${TABLES.map(() => '?').join(', ')}) ORDER BY name`,
        [...TABLES],
      ),
    ).toEqual([...TABLES].sort());

    await env.DB.prepare(
      `INSERT INTO users (id, email, role, created_at) VALUES ('01FACTSUSER00000000000000', 'facts-migration@example.com', 'admin', 1700000000000)`,
    ).run();
    await expect(
      env.DB.prepare(
        `INSERT INTO company_facts (
           id, tenant_id, company, kind, subject, value, source, owner_section,
           verified_at, review_due_at, created_at, created_by, updated_at, updated_by
         ) VALUES (
           'factbad', 'local', 'mantu', 'fact', 'legal_name', 'TEST Missing', 'The legal name is TEST Mantu Group.',
           'bid.qualify', NULL, 1800000000000, 1700000000000, '01FACTSUSER00000000000000', 1700000000000,
           '01FACTSUSER00000000000000'
         )`,
      ).run(),
    ).rejects.toThrow(/CHECK|constraint/i);

    await env.DB.prepare(
      `INSERT INTO company_facts (
         id, tenant_id, company, kind, subject, value, source, owner_section,
         verified_at, review_due_at, created_at, created_by, updated_at, updated_by
       ) VALUES (
         'factok', 'local', 'amaris', 'rate_card', 'TEST consultant day', 'EUR 0', 'The TEST consultant day rate is EUR 0.',
         'bid.pricing', NULL, 1600000000000, 1700000000000, '01FACTSUSER00000000000000', 1700000000000,
         '01FACTSUSER00000000000000'
       )`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO company_fact_revisions (id, fact_id, previous_value, changed_by, changed_at)
       VALUES ('rev1', 'factok', 'EUR 0', '01FACTSUSER00000000000000', 1700000000001)`,
    ).run();

    await apply(downSql);
    expect(
      await names(
        `SELECT name FROM sqlite_master WHERE name IN ('company_facts', 'company_fact_revisions')`,
      ),
    ).toEqual([]);
    expect(await names(`SELECT name FROM sqlite_master WHERE name = 'knowledge_fts'`)).toEqual([
      'knowledge_fts',
    ]);
    const sectionsAfter = await env.DB.prepare(`SELECT count(*) AS n FROM role_sections`).first<{
      n: number;
    }>();
    expect(sectionsAfter?.n).toBe(sectionsBefore?.n);

    await apply(upSql);
  });
});
