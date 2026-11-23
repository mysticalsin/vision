/**
 * Downloads the pinned Tesseract language files into the web build.
 * The bytes are checked against scripts/tessdata.manifest.json and are not stored in git.
 * Cache: node_modules/.cache/tessdata. A mismatch is a failure. Nothing is copied through.
 *
 *   node scripts/fetch-tessdata.mjs
 *
 * `npm run build -w @vision/web` runs this after Vite. `npm run deploy` runs that build first.
 */

import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(HERE, '..');
export const MANIFEST_PATH = join(HERE, 'tessdata.manifest.json');
export const CACHE_DIR = join(REPO_ROOT, 'node_modules', '.cache', 'tessdata');
export const BUILD_OUT = join(REPO_ROOT, 'apps', 'web', 'dist', 'assets', 'tesseract');

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function fileUrl(manifest, name) {
  const { repo, commit, path } = manifest.source;
  return `https://raw.githubusercontent.com/${repo}/${commit}/${path}/${name}`;
}

async function cachedOk(path, entry) {
  try {
    const bytes = await readFile(path);
    return bytes.length === entry.size && sha256Hex(bytes) === entry.sha256;
  } catch {
    return false;
  }
}

/**
 * Checks one manifest entry and returns the cache path. A bad download throws and is not kept.
 * @param {{ name: string, size: number, sha256: string }} entry
 */
export async function materialise(entry, { cacheDir, fetchImpl, url }) {
  const dest = join(cacheDir, entry.name);
  if (await cachedOk(dest, entry)) return dest;
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`tessdata: ${entry.name} answered ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== entry.size) {
    throw new Error(`tessdata: ${entry.name} size ${bytes.length} != ${entry.size}`);
  }
  const hash = sha256Hex(bytes);
  if (hash !== entry.sha256) {
    throw new Error(`tessdata: ${entry.name} sha256 mismatch`);
  }
  await mkdir(cacheDir, { recursive: true });
  const partial = `${dest}.partial`;
  await writeFile(partial, bytes);
  await rename(partial, dest);
  return dest;
}

function runtimeSource(name) {
  const candidates = [
    join(REPO_ROOT, 'node_modules', name),
    join(REPO_ROOT, 'apps', 'web', 'node_modules', name),
  ];
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error(`tessdata: missing ${name}. Run npm install.`);
  return found;
}

/**
 * @param {{
 *   manifest: { source: { repo: string, commit: string, path: string }, files: { name: string, size: number, sha256: string }[] },
 *   cacheDir: string,
 *   outDir: string,
 *   fetchImpl?: typeof fetch,
 *   copyRuntime?: boolean,
 * }} options
 */
export async function fetchTessdata(options) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const { manifest, cacheDir, outDir } = options;
  if (!manifest.files?.length) throw new Error('tessdata: manifest has no files');
  await mkdir(outDir, { recursive: true });
  for (const entry of manifest.files) {
    if (!entry.name || !Number.isInteger(entry.size) || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error(`tessdata: bad manifest entry ${entry.name ?? ''}`);
    }
    const cached = await materialise(entry, {
      cacheDir,
      fetchImpl,
      url: fileUrl(manifest, entry.name),
    });
    await copyFile(cached, join(outDir, entry.name));
  }
  if (options.copyRuntime) {
    const copies = [
      ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
      ['tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
      // Script detection calls the legacy engine. The LSTM-only core does not contain it.
      ['tesseract.js-core/tesseract-core.wasm.js', 'tesseract-core.wasm.js'],
    ];
    for (const [from, to] of copies) {
      await copyFile(runtimeSource(from), join(outDir, to));
    }
  }
}

async function main() {
  const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
  await fetchTessdata({
    manifest,
    cacheDir: CACHE_DIR,
    outDir: BUILD_OUT,
    copyRuntime: true,
  });
  process.stdout.write(`tessdata: ${manifest.files.length} languages in ${BUILD_OUT}\n`);
}

const invoked =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invoked) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : 'tessdata failed'}\n`);
    process.exitCode = 1;
  });
}
