import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type MigrationProblemKind = 'duplicate' | 'gap' | 'pattern' | 'journal';

export type MigrationProblem = {
  kind: MigrationProblemKind;
  detail: string;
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
 * counts once. Wrangler does not read `meta/_journal.json`; that file is
 * drizzle-kit's manifest. Applied names live in the `d1_migrations` table.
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
 * Placeholder. It reads the directory and reports nothing, so a shared
 * numeric prefix is not a failure yet.
 */
export function migrationPrefixProblems(dir: string): MigrationProblem[] {
  readdirSync(dir);
  return [];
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
