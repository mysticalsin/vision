import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { d1MigrationDirs, migrationPrefixProblems } from './migration-prefix.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const created: string[] = [];

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vision-migration-prefix-'));
  created.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeSql(dir: string, names: readonly string[]): void {
  for (const name of names) writeFileSync(join(dir, name), '-- synthetic\n');
}

/** Numbers on main. 0009 is not a file. These copies stay in a temp directory. */
const MAIN_NUMBERS = [
  '0001_init.sql',
  '0002_fts.sql',
  '0003_seed_defaults.sql',
  '0004_share_link.sql',
  '0005_screening_rooms.sql',
  '0006_mcp_connections.sql',
  '0007_problem_room.sql',
  '0008_synthetic_origin.sql',
  '0010_access.sql',
  '0011_knowledge.sql',
] as const;

function kinds(dir: string): string[] {
  return migrationPrefixProblems(dir).map((problem) => problem.kind);
}

describe('migration prefixes', () => {
  it('fails when two files in a temp directory share a numeric prefix', () => {
    const dir = temp();
    expect(dir.startsWith(tmpdir())).toBe(true);
    expect(dir.includes(`${sep}packages${sep}db${sep}migrations`)).toBe(false);
    writeSql(dir, ['0001_alpha.sql', '0001_beta.sql']);
    expect(kinds(dir), 'a shared numeric prefix must be reported').toContain('duplicate');
  });

  it('fails when a number is missing after 0001', () => {
    const dir = temp();
    writeSql(dir, ['0001_alpha.sql', '0003_gamma.sql']);
    expect(kinds(dir)).toContain('gap');
  });

  it('fails when a file does not match NNNN_name.sql', () => {
    const dir = temp();
    writeSql(dir, ['0001_alpha.sql', '0012.sql']);
    expect(kinds(dir)).toContain('pattern');
  });

  it('fails when the journal names a different stem', () => {
    const dir = temp();
    writeSql(dir, ['0001_alpha.sql']);
    mkdirSync(join(dir, 'meta'));
    writeFileSync(
      join(dir, 'meta', '_journal.json'),
      JSON.stringify({
        version: '7',
        dialect: 'sqlite',
        entries: [{ idx: 1, version: '6', when: 1, tag: '0001_other', breakpoints: true }],
      }),
    );
    expect(kinds(dir)).toContain('journal');
  });

  it('accepts a contiguous run from 0001', () => {
    const dir = temp();
    writeSql(dir, ['0001_alpha.sql', '0002_beta.sql', '0003_gamma.sql']);
    expect(migrationPrefixProblems(dir)).toEqual([]);
  });

  it('accepts the historical missing 0009 in a temp copy of the main numbers', () => {
    const dir = temp();
    writeSql(dir, MAIN_NUMBERS);
    expect(migrationPrefixProblems(dir)).toEqual([]);
  });

  it('accepts a new file that continues after 0011 while 0009 stays absent', () => {
    const dir = temp();
    writeSql(dir, [...MAIN_NUMBERS, '0012_next.sql']);
    expect(migrationPrefixProblems(dir)).toEqual([]);
  });

  it('fails when a later number is skipped', () => {
    const dir = temp();
    writeSql(dir, [...MAIN_NUMBERS, '0015_company_facts.sql', '0017_skipped.sql']);
    expect(kinds(dir)).toContain('gap');
  });

  it('accepts the migrations Wrangler is configured to apply', () => {
    const configured = d1MigrationDirs(repoRoot);
    expect(configured).toEqual([resolve(repoRoot, 'packages/db/migrations')]);
    for (const dir of configured) expect(migrationPrefixProblems(dir)).toEqual([]);
  });
});
