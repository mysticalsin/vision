import { env } from 'cloudflare:test';
import { MANTU_GROUP_SIGN_IN_DOMAINS } from '@vision/core';
import { describe, expect, it } from 'vitest';

describe('migration 0003_seed_defaults', () => {
  it('seeds the allowed sign-in domains', async () => {
    const { results } = await env.DB.prepare(
      'SELECT domain FROM allowed_domains ORDER BY domain',
    ).all<{ domain: string }>();
    expect(results.map((r) => r.domain)).toEqual(
      expect.arrayContaining([...MANTU_GROUP_SIGN_IN_DOMAINS]),
    );
  });

  it('seeds the Data & AI service line', async () => {
    const row = await env.DB.prepare(
      `SELECT id, kind, name, slug, position, active FROM taxonomy_terms WHERE kind = 'service_line' AND slug = 'data-ai'`,
    ).first<{ id: string; name: string; position: number; active: number }>();
    expect(row).toMatchObject({ name: 'Data & AI', position: 0, active: 1 });
    expect(row?.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('is idempotent: re-running the seed statements adds nothing', async () => {
    const sql = await seedSql();
    const count = async () =>
      (
        await env.DB.prepare(
          'SELECT (SELECT count(*) FROM allowed_domains) + (SELECT count(*) FROM taxonomy_terms) AS n',
        ).first<{ n: number }>()
      )?.n;
    const before = await count();
    for (const statement of sql) await env.DB.prepare(statement).run();
    expect(await count()).toBe(before);
  });
});

async function seedSql(): Promise<string[]> {
  const migration = (env.TEST_MIGRATIONS as { name: string; queries: string[] }[]).find((m) =>
    m.name.startsWith('0003_seed_defaults'),
  );
  if (!migration) throw new Error('0003_seed_defaults migration not found');
  return migration.queries;
}
