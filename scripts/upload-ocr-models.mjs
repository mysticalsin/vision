/**
 * Downloads the pinned reader files, checks each sha256, and puts them in the
 * existing media bucket with `wrangler r2 object put`.
 *
 * Does not run on import. Does not upload unless you pass --confirm.
 * Run it only when you mean to upload, from a machine that is already logged in:
 *
 *   node scripts/upload-ocr-models.mjs --bucket vision-media --confirm
 *
 * The put arguments do not include --remote. Add that yourself if the logged-in
 * wrangler needs it for the existing bucket. This script does not create a bucket.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(here, '../apps/web/src/lib/ocr/manifest.json');

export function objectKey(file) {
  return `models/${file.repo}/${file.revision}/${file.path}`;
}

export function verifyBytes(file, bytes) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== file.sha256 || bytes.byteLength !== file.bytes) {
    throw new Error(`sha256 mismatch for ${file.path}`);
  }
  return true;
}

export const WRANGLER_VERSION = '4.156.0';

export function wranglerCommand() {
  return ['npx', '--no-install', `wrangler@${WRANGLER_VERSION}`];
}

export function wranglerPutArgs({ bucket, key, file }) {
  return [
    'r2',
    'object',
    'put',
    `${bucket}/${key}`,
    `--file=${file}`,
    '--content-type=application/octet-stream',
  ];
}

function argValue(args, name) {
  const index = args.indexOf(name);
  if (index === -1) return '';
  return args[index + 1] ?? '';
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited ${code}`));
    });
  });
}

async function download(file) {
  const url = `https://huggingface.co/${file.repo}/resolve/${file.revision}/${file.path.split('/').map(encodeURIComponent).join('/')}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed ${response.status} for ${file.path}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  verifyBytes(file, bytes);
  return bytes;
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.includes('--confirm')) {
    console.error(
      'Refusing to download or upload. Pass --confirm when you mean to put the files in the existing bucket.',
    );
    process.exit(1);
  }
  const bucket = argValue(args, '--bucket') || 'vision-media';
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const dir = await mkdtemp(path.join(tmpdir(), 'vision-ocr-'));
  try {
    for (const file of manifest.files) {
      const bytes = await download(file);
      const local = path.join(dir, file.sha256);
      await writeFile(local, bytes);
      const [command, ...prefix] = wranglerCommand();
      await run(command, [
        ...prefix,
        ...wranglerPutArgs({ bucket, key: objectKey(file), file: local }),
      ]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) await main();
