import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Stems named in the deploy doc's migration parenthesis, in that order. */
function documented(): string[] {
  const text = readFileSync(join(root, 'docs/deploy-cloudflare.md'), 'utf8');
  const match = text.match(/packages\/db\/migrations` \(([^)]+)\)/);
  expect(match, 'the deploy doc names the migration files').not.toBeNull();
  return [...match![1].matchAll(/`([^`]+)`/g)].map((found) => found[1]);
}

/** SQL files in packages/db/migrations. A number with no file, such as 0009, is not included. */
function onDisk(): string[] {
  return readdirSync(join(root, 'packages/db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .map((name) => name.slice(0, -'.sql'.length))
    .sort();
}

it('the deploy doc lists the same migrations as the directory', () => {
  expect(documented()).toEqual(onDisk());
});
