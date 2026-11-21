import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type MigrationProblemKind = 'duplicate' | 'gap' | 'pattern' | 'journal';

export type MigrationProblem = {
  kind: MigrationProblemKind;
  detail: string;
};

const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

/**
 * 0009 was never created. docs/deploy-cloudflare.md records that, and main
 * jumps from 0008_synthetic_origin.sql to 0010_access.sql. Renumbering the
 * later files is out of scope, so this is the only absence the check allows.
 * A file named 0009_something.sql still passes. Any other missing number fails.
 */
const ALLOWED_ABSENT = new Set([9]);

const KIND_ORDER: Record<MigrationProblemKind, number> = {
  pattern: 0,
  duplicate: 1,
  gap: 2,
  journal: 3,
};

const SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  '.wrangler',
  '.venv',
  '.cache',
  'coverage',
]);

/**
 * D1 folders Wrangler is configured to apply. Each `migrations_dir` on a
 * wrangler jsonc config is one folder. The same path on several bindings
 * counts once.
 *
 * Wrangler does not read `meta/_journal.json`. That file is drizzle-kit's
 * manifest (the next generated prefix is the last `idx` plus one). Applied
 * names live in the `d1_migrations` table, keyed by filename. The default
 * file pattern is top-level `*.sql` inside `migrations_dir`.
 */
export function d1MigrationDirs(repoRoot: string): string[] {
  const dirs = new Set<string>();
  for (const configPath of wranglerConfigs(repoRoot)) {
    const text = stripJsonc(readFileSync(configPath, 'utf8'));
    for (const match of text.matchAll(/"migrations_dir"\s*:\s*"([^"]+)"/g)) {
      const rel = match[1];
      if (rel === undefined || rel === '') continue;
      dirs.add(resolve(dirname(configPath), rel));
    }
  }
  return [...dirs].sort();
}

/**
 * Problems in one migrations directory. Top-level files must be
 * `NNNN_name.sql`. The four-digit prefixes must be unique and contiguous
 * from 0001, aside from the historical missing 0009. When drizzle's journal
 * is present, its tags must be those stems and its idx values must run
 * 1, 2, 3, ... in order.
 */
export function migrationPrefixProblems(dir: string): MigrationProblem[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [{ kind: 'pattern', detail: message }];
  }

  const problems: MigrationProblem[] = [];
  const byNumber = new Map<number, string[]>();
  const stems = new Set<string>();
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();

  for (const name of files) {
    const match = MIGRATION_FILE.exec(name);
    const prefix = match?.[1];
    if (match === null || prefix === undefined) {
      problems.push({ kind: 'pattern', detail: `${name} does not match NNNN_name.sql` });
      continue;
    }
    const number = Number(prefix);
    const names = byNumber.get(number) ?? [];
    names.push(name);
    byNumber.set(number, names);
    stems.add(name.slice(0, -'.sql'.length));
  }

  for (const [number, names] of [...byNumber.entries()].sort((a, b) => a[0] - b[0])) {
    if (names.length < 2) continue;
    problems.push({
      kind: 'duplicate',
      detail: `${pad(number)} is shared by ${names.sort().join(', ')}`,
    });
  }

  const numbers = [...byNumber.keys()];
  const max = numbers.length === 0 ? 0 : Math.max(...numbers);
  for (const number of numbers) {
    if (number >= 1) continue;
    problems.push({ kind: 'gap', detail: `${pad(number)} is before 0001` });
  }
  if (max < 1) {
    problems.push({
      kind: 'gap',
      detail: '0001 is missing; numbers must be contiguous from 0001',
    });
  } else {
    for (let number = 1; number <= max; number += 1) {
      if (byNumber.has(number) || ALLOWED_ABSENT.has(number)) continue;
      problems.push({
        kind: 'gap',
        detail: `${pad(number)} is missing; numbers must be contiguous from 0001`,
      });
    }
  }

  problems.push(...journalProblems(dir, stems));
  problems.sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.detail.localeCompare(b.detail),
  );
  return problems;
}

function journalProblems(dir: string, stems: ReadonlySet<string>): MigrationProblem[] {
  const journalPath = resolve(dir, 'meta', '_journal.json');
  if (!existsSync(journalPath)) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(journalPath, 'utf8')) as unknown;
  } catch {
    return [{ kind: 'journal', detail: 'meta/_journal.json is not valid JSON' }];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) {
    return [{ kind: 'journal', detail: 'meta/_journal.json has no entries array' }];
  }

  const problems: MigrationProblem[] = [];
  const tags: string[] = [];
  parsed.entries.forEach((entry: unknown, index) => {
    if (!isRecord(entry) || typeof entry.tag !== 'string' || typeof entry.idx !== 'number') {
      problems.push({ kind: 'journal', detail: `journal entry ${index} is missing idx or tag` });
      return;
    }
    if (entry.idx !== index + 1) {
      problems.push({
        kind: 'journal',
        detail: `journal idx ${entry.idx} is not contiguous from 1`,
      });
    }
    tags.push(entry.tag);
  });

  const tagSet = new Set(tags);
  if (tagSet.size !== tags.length) {
    problems.push({ kind: 'journal', detail: 'journal tags are not unique' });
  }
  for (const tag of [...tagSet].sort()) {
    if (!stems.has(tag)) {
      problems.push({ kind: 'journal', detail: `journal tag ${tag} has no migration file` });
    }
  }
  for (const stem of [...stems].sort()) {
    if (!tagSet.has(stem)) {
      problems.push({ kind: 'journal', detail: `migration ${stem}.sql is not in the journal` });
    }
  }
  return problems;
}

function pad(number: number): string {
  return String(number).padStart(4, '0');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function wranglerConfigs(repoRoot: string): string[] {
  const found: string[] = [];
  const stack = [repoRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) break;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue;
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (entry.isFile() && /^wrangler.*\.jsonc$/.test(entry.name)) found.push(full);
    }
  }
  return found.sort();
}

function stripJsonc(text: string): string {
  return text.replace(
    /("(?:\\.|[^"\\])*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (_match, stringLiteral: string | undefined) => stringLiteral ?? '',
  );
}
