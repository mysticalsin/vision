/**
 * Splits built files larger than 8 MiB so each served part stays within that size.
 * The original is removed. A manifest lists how to put it back together.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIMIT = 8 * 1024 * 1024;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'apps', 'web', 'dist');
const ARTIFACTS = '/opt/cursor/artifacts/vision-bundle';

async function filesIn(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesIn(path)));
    else found.push(path);
  }
  return found;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

const files = [];
for (const path of await filesIn(DIST)) {
  const bytes = await readFile(path);
  if (bytes.length <= LIMIT) continue;
  const name = relative(DIST, path).split('/').pop();
  const parts = [];
  for (let offset = 0, index = 0; offset < bytes.length; offset += LIMIT, index += 1) {
    const slice = bytes.subarray(offset, offset + LIMIT);
    const part = `${name}.part${String(index).padStart(3, '0')}`;
    await writeFile(join(dirname(path), part), slice);
    parts.push(part);
  }
  await rm(path);
  files.push({ name, sha256: sha256(bytes), size: bytes.length, parts });
  process.stdout.write(`split ${name} into ${parts.length}\n`);
}

const listed = new Set(files.map((file) => file.name));
for (const path of await filesIn(DIST)) {
  const name = relative(DIST, path).split('/').pop() ?? '';
  if (!name.includes('ort-wasm') || listed.has(name) || name.endsWith('.json') || name.includes('.part'))
    continue;
  const bytes = await readFile(path);
  files.push({ name, sha256: sha256(bytes), size: bytes.length, parts: [name] });
  listed.add(name);
}

const manifest = { limitBytes: LIMIT, files };
const body = `${JSON.stringify(manifest, null, 2)}\n`;
await writeFile(join(DIST, 'assets', 'bundle-parts.json'), body);
await mkdir(ARTIFACTS, { recursive: true });
await writeFile(join(ARTIFACTS, 'manifest.json'), body);
for (const file of files) {
  for (const part of file.parts) {
    const bytes = await readFile(join(DIST, 'assets', part));
    await writeFile(join(ARTIFACTS, part), bytes);
  }
}
process.stdout.write(`bundle parts ${files.reduce((n, file) => n + file.parts.length, 0)}\n`);
